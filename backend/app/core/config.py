import logging
import os
import secrets
from pathlib import Path

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

_DEFAULT_DATA_DIR = Path(__file__).resolve().parent.parent.parent / "data"
SECRET_KEY_FILENAME = ".folio_secret_key"
MASTER_HASH_FILENAME = ".folio_master_hash"
DEFAULT_MAX_UPLOAD_MB = 25

_generated_key: str | None = None


def _load_or_create_key(key_file: Path) -> str:
    """Read the persisted signing key, creating it with fresh randomness if absent.

    O_EXCL makes creation atomic, so concurrent workers starting together all end
    up reading the same key. If the directory is not writable, an in-memory key is
    still unpredictable; sessions just won't survive a restart.
    """
    try:
        existing = key_file.read_text(encoding="utf-8").strip()
        if existing:
            return existing
    except OSError as exc:
        # No readable key file yet (or unreadable): fall through and mint one.
        logging.getLogger("folio.config").debug("Session key file not readable: %s", exc)

    key = secrets.token_hex(32)
    try:
        key_file.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(key_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(key)
    except FileExistsError:
        try:
            return key_file.read_text(encoding="utf-8").strip() or key
        except OSError:
            return key
    except OSError as exc:
        # Unwritable directory: the in-memory key still works for this process.
        logging.getLogger("folio.config").debug("Session key file not writable: %s", exc)
    return key


def generated_secret_key(key_file: Path | None = None) -> str:
    """The session signing key used when FOLIO_SECRET_KEY is unset.

    Random per installation and persisted next to the database, so a dev session
    survives uvicorn reloads and container restarts. It is never derived from
    anything in the source or the image: a key every reader of the repository
    can compute (e.g. from the fixed /app path in the container) lets anyone
    forge a session.

    Production refuses to start on it, because on Lambda each container would
    hold a different key; see validate_production_settings.
    """
    global _generated_key
    if _generated_key is None:
        _generated_key = _load_or_create_key(key_file or _DEFAULT_DATA_DIR / SECRET_KEY_FILENAME)
    return _generated_key


def is_lambda_runtime() -> bool:
    """True when running inside AWS Lambda (the runtime always sets this variable).

    Only Lambda keeps archives in S3 (see Settings.archives_in_s3): Docker and
    local runs are for development and never talk to AWS storage.
    """
    return bool(os.getenv("AWS_LAMBDA_FUNCTION_NAME"))


def _max_upload_mb() -> int:
    raw = os.getenv("FOLIO_MAX_UPLOAD_MB", "")
    try:
        value = int(raw) if raw.strip() else DEFAULT_MAX_UPLOAD_MB
    except ValueError:
        value = DEFAULT_MAX_UPLOAD_MB
    return value if value > 0 else DEFAULT_MAX_UPLOAD_MB


def fetch_secret_string(secret_arn: str, region: str | None = None) -> str:
    """Read a Secrets Manager secret's SecretString, used verbatim.

    The template generates both secrets with GenerateSecretString and no
    template, so the value is a plain random string rather than JSON. Any
    failure propagates: starting with a missing signing or origin key would
    either break every session or silently disable edge verification.
    """
    import boto3

    # The region is part of the ARN (arn:aws:secretsmanager:<region>:...).
    parts = secret_arn.split(":")
    arn_region = parts[3] if len(parts) > 3 and parts[3] else None
    client = boto3.client(
        "secretsmanager",
        region_name=arn_region or region or os.getenv("AWS_REGION", os.getenv("AWS_DEFAULT_REGION", "ca-central-1")),
    )
    value = client.get_secret_value(SecretId=secret_arn).get("SecretString") or ""
    if not value:
        raise RuntimeError(f"Secret {secret_arn} has no SecretString value")
    return value


def master_hash_file(data_dir: Path) -> Path:
    """Where /api/auth/setup persists the master passphrase hash."""
    return Path(data_dir) / MASTER_HASH_FILENAME


def load_persisted_master_hash(hash_file: Path) -> str:
    try:
        value = hash_file.read_text(encoding="utf-8").strip()
    except OSError:
        return ""
    return value if value.startswith(("$2a$", "$2b$", "$2y$")) else ""


def persist_master_hash(hash_file: Path, password_hash: str) -> bool:
    """Write the hash once with O_EXCL and mode 0600.

    Returns False when the file already exists, i.e. another worker completed
    setup first; the caller must then treat setup as already done.
    """
    hash_file.parent.mkdir(parents=True, exist_ok=True)
    try:
        fd = os.open(hash_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        return False
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(password_hash)
    return True


class Settings(BaseSettings):
    PROJECT_NAME: str = "Folio"
    API_V1_STR: str = "/api"
    
    # Base directory
    BASE_DIR: Path = Path(__file__).resolve().parent.parent.parent
    
    # Local files: the generated signing key, the master passphrase hash, and
    # closed-year archives on Docker and local installs.
    DATA_DIR: Path = Path(os.getenv("FOLIO_DATA_DIR", str(_DEFAULT_DATA_DIR)))

    # Database. Local, Docker and tests use Postgres through DATABASE_URL; the AWS
    # deployment sets DSQL_ENDPOINT and connects with short-lived IAM tokens.
    DATABASE_URL: str = os.getenv(
        "DATABASE_URL", "postgresql+psycopg://folio:folio@127.0.0.1:5433/folio"
    )
    DSQL_ENDPOINT: str = os.getenv("DSQL_ENDPOINT", "")
    # Database role the app signs in as. The deploy step maps it to the Lambda
    # role; migrations sign in as "admin".
    DSQL_USER: str = os.getenv("DSQL_USER", "folio_app")

    @property
    def is_dsql(self) -> bool:
        return bool(self.DSQL_ENDPOINT)

    # Environment & Mode
    ENVIRONMENT: str = os.getenv("FOLIO_ENV", "development")

    # Default currency for new accounts and transactions. Folio targets Canadian
    # households -- its merchant rules, bank parsers, and mortgage compounding all
    # assume CAD -- so a foreign-currency row is the exception, not the baseline.
    DEFAULT_CURRENCY: str = os.getenv("FOLIO_DEFAULT_CURRENCY", "CAD")

    # The household's time zone (IANA name). "Today", the current month and
    # closed-year boundaries follow it, not the server's clock (UTC on the
    # serverless deployment, where 20:00 in Toronto is already tomorrow).
    TIMEZONE: str = os.getenv("FOLIO_TIMEZONE", "America/Toronto")

    # Skip migration + seeding on app startup. Set by the test suite, which builds
    # its own schema in the test database and must not touch the developer one.
    SKIP_STARTUP_TASKS: bool = os.getenv("FOLIO_SKIP_STARTUP_TASKS", "").lower() in ("1", "true", "yes")
    
    # Document / statement upload directory & limits.
    # Overridable because Lambda's filesystem is read-only outside /tmp -- without
    # this, statement upload fails in the serverless deployment.
    UPLOAD_DIR: Path = Path(os.getenv("FOLIO_UPLOAD_DIR", str(BASE_DIR / "data" / "uploads")))
    # FOLIO_MAX_UPLOAD_MB (default 25). The SAM template sets 4 because a Lambda
    # Function URL rejects request payloads above 6 MB.
    MAX_UPLOAD_MB: int = _max_upload_mb()
    MAX_UPLOAD_SIZE_BYTES: int = _max_upload_mb() * 1024 * 1024
    
    # Largest file a download builds. A Lambda Function URL response is capped
    # at 6 MB and binary bodies are base64-encoded in it, which adds a third,
    # so 4 MiB on AWS. Elsewhere it only keeps memory bounded.
    MAX_DOWNLOAD_BYTES: int = (4 if is_lambda_runtime() else 100) * 1024 * 1024
    # Transactions in one CSV export, which keeps it within a request's time.
    EXPORT_MAX_ROWS: int = 100_000

    # Bucket for closed-year archives. Honoured only on Lambda; see archives_in_s3.
    S3_BUCKET_NAME: str = os.getenv("S3_BUCKET_NAME", "")
    AWS_REGION: str = os.getenv("AWS_REGION", os.getenv("AWS_DEFAULT_REGION", "ca-central-1"))
    
    # Security & Local Vault Authentication
    # `or` rather than a getenv default: an env var present but empty (a common
    # docker-compose pattern) must not leave the signing key blank.
    SECRET_KEY: str = os.getenv("FOLIO_SECRET_KEY") or generated_secret_key(
        DATA_DIR / SECRET_KEY_FILENAME
    )
    FOLIO_MASTER_PASSWORD: str = os.getenv("FOLIO_MASTER_PASSWORD", "")
    FOLIO_MASTER_PASSWORD_HASH: str = os.getenv("FOLIO_MASTER_PASSWORD_HASH", "")
    # Secrets Manager ARNs (Lambda). When set they take precedence over
    # FOLIO_SECRET_KEY / FOLIO_ORIGIN_VERIFY_SECRET, which still work for Docker.
    FOLIO_SESSION_SECRET_ARN: str = os.getenv("FOLIO_SESSION_SECRET_ARN", "")
    FOLIO_ORIGIN_SECRET_ARN: str = os.getenv("FOLIO_ORIGIN_SECRET_ARN", "")
    # Passphrase sessions slide: they last this long after the last visit.
    SESSION_EXPIRE_DAYS: int = 7
    JWT_ALGORITHM: str = "HS256"
    
    # AWS Cognito Zero-Trust Identity
    COGNITO_USER_POOL_ID: str = os.getenv("COGNITO_USER_POOL_ID", "")
    COGNITO_CLIENT_ID: str = os.getenv("COGNITO_CLIENT_ID", "")
    COGNITO_REGION: str = os.getenv("COGNITO_REGION", os.getenv("AWS_DEFAULT_REGION", "ca-central-1"))
    # This email always signs in as a household owner (deploy.ps1 -OwnerEmail).
    FOLIO_OWNER_EMAIL: str = os.getenv("FOLIO_OWNER_EMAIL", "")
    
    @property
    def is_cognito_enabled(self) -> bool:
        return bool(self.COGNITO_USER_POOL_ID and self.COGNITO_CLIENT_ID)

    @property
    def cognito_issuer(self) -> str:
        return f"https://cognito-idp.{self.COGNITO_REGION}.amazonaws.com/{self.COGNITO_USER_POOL_ID}"

    @property
    def cognito_jwks_url(self) -> str:
        return f"{self.cognito_issuer}/.well-known/jwks.json"

    # AWS Bedrock LLM Recourse for Transaction Classification
    FOLIO_BEDROCK_ENABLED: bool = os.getenv("FOLIO_BEDROCK_ENABLED", "").lower() in ("1", "true", "yes")
    FOLIO_BEDROCK_MODEL_ID: str = os.getenv("FOLIO_BEDROCK_MODEL_ID", "amazon.nova-micro-v1:0")
    FOLIO_BEDROCK_REGION: str = os.getenv("FOLIO_BEDROCK_REGION", os.getenv("AWS_DEFAULT_REGION", "ca-central-1"))
    # Reading photos of receipts (AWS Textract). The template turns it on; PDFs
    # that hold text are read without it.
    FOLIO_RECEIPT_READING: bool = os.getenv("FOLIO_RECEIPT_READING", "").strip().lower() in ("1", "true", "yes")
    FOLIO_RECEIPT_READING_REGION: str = (
        os.getenv("FOLIO_RECEIPT_READING_REGION") or os.getenv("AWS_REGION") or os.getenv("AWS_DEFAULT_REGION") or "ca-central-1"
    )
    FOLIO_CLASSIFICATION_THRESHOLD: float = float(os.getenv("FOLIO_CLASSIFICATION_THRESHOLD", "0.75"))

    # Model Context Protocol (MCP) Remote Server & Built-in OAuth 2.1
    FOLIO_MCP_ENABLED: bool = os.getenv("FOLIO_MCP_ENABLED", "true").strip().lower() not in ("0", "false", "no", "off")
    FOLIO_PUBLIC_URL: str = os.getenv("FOLIO_PUBLIC_URL", "").strip().rstrip("/")
    MCP_ACCESS_TOKEN_TTL_SECONDS: int = 3600
    MCP_REFRESH_TOKEN_TTL_DAYS: int = 30
    MCP_AUTH_CODE_TTL_SECONDS: int = 60

    # Edge Origin Verification (CloudFront / WAF secret header)
    FOLIO_ORIGIN_VERIFY_SECRET: str = os.getenv("FOLIO_ORIGIN_VERIFY_SECRET", "")
    
    # CORS Origins (parsed from comma-separated env or defaults for local dev)
    @property
    def CORS_ORIGINS(self) -> list[str]:
        raw_origins = os.getenv("FOLIO_CORS_ORIGINS", "")
        if raw_origins:
            return [origin.strip() for origin in raw_origins.split(",") if origin.strip()]
        # The SPA is served from the same origin in production, so no cross-origin
        # caller needs credentials. Localhost defaults are for the Vite dev server.
        if self.is_production:
            return []
        return [
            "http://localhost:5173",
            "http://127.0.0.1:5173",
            "http://localhost:3000",
            "http://localhost:8000",
        ]

    model_config = SettingsConfigDict(
        env_file=".env",
        extra="ignore"
    )

    @model_validator(mode="after")
    def _resolve_external_secrets(self) -> "Settings":
        if self.FOLIO_SESSION_SECRET_ARN:
            self.SECRET_KEY = fetch_secret_string(self.FOLIO_SESSION_SECRET_ARN, self.AWS_REGION)
        if self.FOLIO_ORIGIN_SECRET_ARN:
            self.FOLIO_ORIGIN_VERIFY_SECRET = fetch_secret_string(self.FOLIO_ORIGIN_SECRET_ARN, self.AWS_REGION)
        # A passphrase set through /api/auth/setup survives restarts.
        if not self.FOLIO_MASTER_PASSWORD_HASH and not self.FOLIO_MASTER_PASSWORD:
            self.FOLIO_MASTER_PASSWORD_HASH = load_persisted_master_hash(
                master_hash_file(self.DATA_DIR)
            )
        return self

    @property
    def is_lambda(self) -> bool:
        return is_lambda_runtime()

    @property
    def archives_in_s3(self) -> bool:
        """Keep closed-year archives in S3 only on Lambda, and only when a bucket is set.

        Docker and local runs keep them under DATA_DIR/archives and never write to
        S3, even when S3_BUCKET_NAME happens to be set (warn_ignored_s3_bucket
        logs that once).
        """
        return bool(self.S3_BUCKET_NAME) and is_lambda_runtime()

    @property
    def is_production(self) -> bool:
        """Production guards apply on every AWS stack (prod, qa, staging, ...).

        Lambda is always treated as production: each stack is internet-facing
        and its secrets come from the template. Outside Lambda, FOLIO_ENV=prod or
        production opts a self-hosted run into the same guards. ("prod" is the
        SAM/deploy.ps1 default EnvironmentName.)
        """
        return is_lambda_runtime() or self.ENVIRONMENT.lower() in ("production", "prod")


settings = Settings()

_warn_state = {"s3_ignored": False}


def warn_ignored_s3_bucket(current: Settings = settings) -> bool:
    """Log once that S3_BUCKET_NAME is ignored outside Lambda. Returns whether it warned."""
    if _warn_state["s3_ignored"] or not current.S3_BUCKET_NAME or is_lambda_runtime():
        return False
    _warn_state["s3_ignored"] = True
    logging.getLogger("folio.config").warning(
        "S3_BUCKET_NAME is set but ignored: archives go to S3 only on AWS Lambda. "
        "Docker and local runs keep them in the data directory."
    )
    return True


def validate_production_settings(current: Settings = settings) -> list[str]:
    """Configuration that is merely unwise in development but unsafe in production.

    Returned as a list so the caller can report every problem at once rather than
    making the operator fix them one restart at a time.
    """
    if not current.is_production:
        return []

    problems: list[str] = []

    if (
        not current.is_cognito_enabled
        or current.FOLIO_MASTER_PASSWORD
        or current.FOLIO_MASTER_PASSWORD_HASH
    ) and current.SECRET_KEY == _generated_key:
        problems.append(
            "FOLIO_SECRET_KEY is unset, so sessions are signed with a key generated "
            "on this host, which is not shared across instances. Set it to a random secret."
        )

    if current.FOLIO_MASTER_PASSWORD and not current.FOLIO_MASTER_PASSWORD_HASH:
        problems.append(
            "FOLIO_MASTER_PASSWORD stores the passphrase in plain text (and it is "
            "visible to anyone who can read the process environment). Set "
            "FOLIO_MASTER_PASSWORD_HASH to a bcrypt hash instead."
        )

    return problems
