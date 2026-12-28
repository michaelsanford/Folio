import React from "react";
import { AlertTriangle, ArrowRight } from "lucide-react";
import type {
  CraRespInfo,
  CraSummaryResponse,
  GoalType,
  HouseholdMember,
  MyContributionRoom,
  RoomPlan,
  RoomPlanName,
} from "../../types";
import { CRA_URLS } from "../../constants/canadianAccountTypes";
import { formatDate, formatMoney, joinNaturally } from "../../utils/format";
import { InfoTip } from "../common/InfoTip";
import { Money } from "../common/Money";
import { hairline, section, sectionHeader, sectionSub, sectionTitle } from "../common/ui";

const linkButton =
  "min-h-11 md:min-h-0 inline-flex items-center gap-1 text-base md:text-sm font-semibold text-accent-subtle hover:underline underline-offset-4 cursor-pointer";
const headline = "font-display text-2xl md:text-3xl font-medium leading-tight text-main break-words min-w-0";

const Bar: React.FC<{ value: number; of: number; tone?: string }> = ({ value, of, tone }) => (
  <div className="mt-4 w-full h-1.5 rounded-full bg-surface-subtle overflow-hidden">
    <div
      className={`h-full rounded-full transition-[width] duration-500 ${tone ?? ""}`}
      style={{
        width: `${of > 0 ? Math.min(100, (value / of) * 100) : value > 0 ? 100 : 0}%`,
        backgroundColor: tone ? undefined : "var(--text-secondary)",
      }}
    />
  </div>
);

/** What is left of one's own room, in words as well as colour. */
const Left: React.FC<{ remaining: number }> = ({ remaining }) =>
  remaining < 0 ? (
    <span className="inline-flex items-center gap-1 text-sm text-negative">
      <AlertTriangle className="w-4 h-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
      <span>
        <Money value={-remaining} tone="neg" /> over your room
      </span>
    </span>
  ) : (
    <span className="text-sm text-sub">
      <Money value={remaining} /> remaining
    </span>
  );

const CardFooter: React.FC<{ note: React.ReactNode; children?: React.ReactNode }> = ({ note, children }) => (
  <div className={`mt-5 pt-3 ${hairline} flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm text-sub`}>
    <span className="min-w-0 break-words">{note}</span>
    <span className="flex flex-wrap items-center gap-x-4">{children}</span>
  </div>
);

const TrackButton: React.FC<{ onClick: () => void }> = ({ onClick }) => (
  <button type="button" onClick={onClick} className={linkButton}>
    Track as a goal <ArrowRight className="w-4 h-4" strokeWidth={1.5} />
  </button>
);

interface CardHeadingProps {
  title: string;
  tag: string;
  infoLabel: string;
  infoDescription: string;
  infoUrl: string;
  infoLinkLabel: string;
}

const CardHeading: React.FC<CardHeadingProps> = ({ title, tag, infoLabel, infoDescription, infoUrl, infoLinkLabel }) => (
  <div className={sectionHeader}>
    <div className="flex items-center gap-1.5">
      <h2 className={`${sectionTitle} min-w-0 break-words`}>{title}</h2>
      <InfoTip label={infoLabel} title={title} description={infoDescription} href={infoUrl} linkLabel={infoLinkLabel} />
    </div>
    <p className={sectionSub}>{tag}</p>
  </div>
);

interface CraRoomCardProps extends CardHeadingProps {
  plan: RoomPlanName;
  contributed: number;
  /** The year's standard amount; left out where it isn't anyone's room (RRSP). */
  limit?: number;
  remainingRaw?: number;
  /** More than this year's amount went in: someone should check their room. */
  exceeded?: boolean;
  /** Over whatever room was carried forward, so a real excess. */
  certain?: boolean;
  warning?: string;
  warningLabel?: string;
  warningUrl?: string;
  warningLinkLabel?: string;
  footnote: React.ReactNode;
  /** A line under the figures, e.g. the RRSP window. */
  detail?: React.ReactNode;
  /** The viewer's own room, when they entered it. */
  own?: RoomPlan;
  /** The card's figures are the viewer's alone, so their room can head it. */
  ownView: boolean;
  /** Left out for people who can't keep a figure. */
  onEditRoom?: () => void;
  /** Left out for people who can only look. */
  onTrack?: () => void;
}

/** One plan's room section (TFSA, FHSA or RRSP). */
const CraRoomCard: React.FC<CraRoomCardProps> = (props) => {
  const { plan, contributed, limit, remainingRaw, exceeded, certain, footnote, detail, own, ownView } = props;
  const room = own?.room ?? null;
  // Their room heads the card only when nobody else's money is in its figures.
  const merged = ownView && own !== undefined && room !== null;
  const remaining = remainingRaw ?? limit ?? 0;
  const isOver = remaining < 0;
  const warning = props.warning && (
    <InfoTip
      tone={certain ? "negative" : "subtle"}
      label={props.warningLabel ?? ""}
      title={certain ? "Over the limit" : "Check your room"}
      description={props.warning}
      href={props.warningUrl}
      linkLabel={props.warningLinkLabel}
    />
  );

  return (
    <section className={`${section} flex flex-col justify-between`}>
      <div>
        <CardHeading {...props} />

        {merged ? (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-2">
              <div className={headline}>
                <Money value={own.contributed} />
                <span className="ml-2 font-sans text-sm text-sub">
                  of <Money value={room} /> room from your CRA notice
                </span>
              </div>
              <span className="inline-flex items-center gap-1">
                <Left remaining={own.remaining ?? 0} />
                {certain && warning}
              </span>
            </div>
            <p className="mt-1 text-sm text-sub">Only you can see this</p>
            <Bar value={own.contributed} of={room} tone={(own.remaining ?? 0) < 0 ? "bg-negative" : undefined} />
          </>
        ) : limit === undefined ? (
          <div className={headline}>
            <Money value={contributed} />
            <span className="ml-2 font-sans text-sm text-sub">contributed</span>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-2">
              <div className={headline}>
                <Money value={contributed} />
                <span className="ml-2 font-sans text-sm text-sub">
                  of <Money value={limit} cents={false} /> this year
                </span>
              </div>
              <span className={`inline-flex items-center gap-1 text-sm ${certain ? "text-negative" : isOver ? "text-warning" : "text-sub"}`}>
                <span>
                  <Money value={Math.abs(remaining)} cents={false} tone={certain ? "neg" : isOver ? "warn" : "auto"} />{" "}
                  {isOver ? "over this year's amount" : "remaining"}
                </span>
                {exceeded && warning}
              </span>
            </div>
            <Bar value={contributed} of={limit} tone={certain ? "bg-negative" : exceeded ? "bg-warning" : undefined} />
          </>
        )}

        {detail && <p className="mt-3 text-sm text-sub break-words">{detail}</p>}

        {!merged && own && room !== null && (
          <div className="mt-4 flex flex-col gap-1 text-sm text-sub">
            <p className="break-words">
              Your own room from your CRA notice: <Money value={room} className="text-main" />. You have contributed{" "}
              <Money value={own.contributed} className="text-main" />.
            </p>
            <Left remaining={own.remaining ?? 0} />
            <p>Only you can see this</p>
          </div>
        )}
      </div>

      <CardFooter note={footnote}>
        {props.onEditRoom && (
          <button type="button" onClick={props.onEditRoom} className={linkButton}>
            {room === null ? `Add your ${plan} room` : `Change your ${plan} room`}
          </button>
        )}
        {props.onTrack && <TrackButton onClick={props.onTrack} />}
      </CardFooter>
    </section>
  );
};

/** One RESP: the limits are the child's, so there is no household figure. */
const RespCard: React.FC<{ resp: CraRespInfo; year: number; onTrack?: () => void }> = ({ resp, year, onTrack }) => (
  <section className={`${section} flex flex-col justify-between`}>
    <div>
      <CardHeading
        title={`RESP: ${resp.account_name} (${year})`}
        tag="Education savings"
        infoLabel={`RESP rules for ${resp.account_name}`}
        infoDescription={`There is no yearly contribution limit. The lifetime limit is ${formatMoney(resp.lifetime_limit, { cents: false })} per child, across all their RESPs, from anyone. The basic grant is 20% of contributions, usually up to $500 a year per child.`}
        infoUrl={CRA_URLS.respContributions}
        infoLinkLabel="RESP contributions (Canada.ca)"
      />
      <div className={headline}>
        <Money value={resp.contributed} />
        <span className="ml-2 font-sans text-sm text-sub">contributed this year</span>
      </div>
      <Bar value={resp.lifetime_contributions} of={resp.lifetime_limit} />
      <div className="mt-3 flex flex-col gap-1 text-sm text-sub break-words">
        <p>
          <Money value={resp.lifetime_contributions} className="text-main" /> of{" "}
          <Money value={resp.lifetime_limit} cents={false} /> lifetime recorded in Folio
        </p>
        <p>
          Estimated basic grant for {year}: <Money value={resp.estimated_grant} className="text-main" />
        </p>
        {resp.more_for_full_grant > 0 && (
          <p>
            <Money value={resp.more_for_full_grant} className="text-main" /> more this year would earn the full $500 grant
          </p>
        )}
        {resp.exceeds_lifetime_amount && (
          <p className="inline-flex items-start gap-1 text-warning">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
            <span>
              More than {formatMoney(resp.lifetime_limit, { cents: false })} is recorded. The limit is per child, so
              check who this plan is for.
            </span>
          </p>
        )}
      </div>
    </div>
    <CardFooter note="Limits are per child. Folio doesn't know what others contribute.">
      <a href={CRA_URLS.cesg} target="_blank" rel="noopener noreferrer" className={linkButton}>
        Grant rules (Canada.ca)
      </a>
      {onTrack && <TrackButton onClick={onTrack} />}
    </CardFooter>
  </section>
);

interface RoomSectionProps {
  summary: CraSummaryResponse;
  room: MyContributionRoom | null;
  /** "ALL" or a member id. */
  selectedMemberId: string;
  householdMembers: HouseholdMember[];
  myMemberId: string | null;
  canEdit: boolean;
  onTrack: (type: GoalType, accountId?: string) => void;
  onEditRoom: (plan: RoomPlanName, year: number) => void;
}

/** The registered plans' room cards. */
export const RoomSection: React.FC<RoomSectionProps> = ({
  summary,
  room,
  selectedMemberId,
  householdMembers,
  myMemberId,
  canEdit,
  onTrack,
  onEditRoom,
}) => {
  /** Whether anyone put in more than this year's amount, and whether that is surely an excess. */
  const roomFor = (accountType: string, contributed: number, limit: number) => {
    const people = summary.limits?.filter((l) => l.account_type === accountType);
    if (!people?.length) return { exceeded: contributed > limit, certain: false };
    const certain = people.some((l) => l.is_over_limit);
    return { exceeded: certain || people.some((l) => l.exceeds_annual_amount), certain };
  };
  const tfsaRoom = roomFor("TFSA", summary.tfsa_contributed, summary.tfsa_annual_limit);
  const fhsaRoom = roomFor("FHSA", summary.fhsa_contributed, summary.fhsa_annual_limit);

  const ownView =
    myMemberId !== null &&
    (selectedMemberId === myMemberId ||
      (selectedMemberId === "ALL" && householdMembers.length === 1 && householdMembers[0].id === myMemberId));
  // On someone else's cards, one's own room would read as theirs.
  const showOwn = selectedMemberId === "ALL" || selectedMemberId === myMemberId;
  const ownOf = (plan: RoomPlanName) =>
    showOwn && room?.linked ? room.plans.find((p) => p.plan === plan) : undefined;
  const roomProps = (plan: RoomPlanName) => {
    const own = ownOf(plan);
    return {
      plan,
      own,
      ownView,
      onEditRoom: canEdit && own ? () => onEditRoom(plan, own.year) : undefined,
    };
  };

  const rrsp = summary.rrsp ?? [];
  const ownRrsp = ownOf("RRSP");
  const rrspYear = summary.rrsp_year ?? summary.tax_year;
  const rrspDates =
    summary.rrsp_window_start && summary.rrsp_window_end
      ? `Counts ${formatDate(summary.rrsp_window_start)} to ${formatDate(summary.rrsp_window_end)}.`
      : "";
  const unconverted = summary.unconverted_currencies ?? [];

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-12 lg:gap-16">
      <CraRoomCard
        {...roomProps("TFSA")}
        title={`TFSA contribution room (${summary.tax_year})`}
        tag="Statutory individual room"
        infoLabel="TFSA CRA contribution room rules"
        infoDescription="Statutory individual room indexed to inflation. Unused room carries forward indefinitely; withdrawals are re-added on January 1 of the following year."
        infoUrl={CRA_URLS.tfsaContributing}
        infoLinkLabel="CRA TFSA contribution rules (Canada.ca)"
        contributed={summary.tfsa_contributed}
        limit={summary.tfsa_total_limit ?? summary.tfsa_annual_limit}
        remainingRaw={summary.tfsa_remaining_room}
        exceeded={tfsaRoom.exceeded}
        certain={tfsaRoom.certain}
        warning={`More than this year's ${formatMoney(summary.tfsa_annual_limit, { cents: false })} went in. That is fine if unused room from earlier years, or withdrawals made last year, cover it. Folio doesn't know that room, so check it in CRA My Account. The 1% per month penalty tax applies only to a real excess.`}
        warningLabel="Check your TFSA contribution room"
        warningUrl={CRA_URLS.tfsaOvercontribute}
        warningLinkLabel="CRA TFSA excess rules (Canada.ca)"
        footnote="Federal annual limit indexed to inflation"
        onTrack={canEdit ? () => onTrack("TFSA_ANNUAL") : undefined}
      />
      <CraRoomCard
        {...roomProps("FHSA")}
        title={`FHSA contribution room (${summary.tax_year})`}
        tag="Tax-deductible and tax-free"
        infoLabel="FHSA CRA contribution room rules"
        infoDescription={`Tax-deductible contributions and tax-free qualifying withdrawals, up to ${formatMoney(summary.fhsa_annual_limit, { cents: false })} per year (${formatMoney(summary.fhsa_lifetime_limit, { cents: false })} lifetime ceiling). Unused room carries forward, up to one year's limit.`}
        infoUrl={CRA_URLS.fhsaContributing}
        infoLinkLabel="CRA FHSA contribution rules (Canada.ca)"
        contributed={summary.fhsa_contributed}
        limit={summary.fhsa_total_limit ?? summary.fhsa_annual_limit}
        remainingRaw={summary.fhsa_remaining_room}
        exceeded={fhsaRoom.exceeded}
        certain={fhsaRoom.certain}
        warning={
          fhsaRoom.certain
            ? `FHSA contributions are over the most anyone can have: ${formatMoney(summary.fhsa_annual_limit * 2, { cents: false })} in a year, with a full year carried forward, or ${formatMoney(summary.fhsa_lifetime_limit, { cents: false })} in a lifetime. A 1% per month tax penalty applies to the excess.`
            : `More than this year's ${formatMoney(summary.fhsa_annual_limit, { cents: false })} went in. That is fine if up to one year's unused room was carried forward. Folio doesn't know that room, so check it in CRA My Account. A 1% per month tax penalty applies only to a real excess.`
        }
        warningLabel={fhsaRoom.certain ? "FHSA CRA excess contribution warning" : "Check your FHSA contribution room"}
        warningUrl={CRA_URLS.fhsaOvercontribute}
        warningLinkLabel="CRA FHSA excess rules (Canada.ca)"
        footnote={`${formatMoney(summary.fhsa_lifetime_limit, { cents: false })} lifetime statutory ceiling`}
        onTrack={canEdit ? () => onTrack("FHSA_ANNUAL") : undefined}
      />
      {(rrsp.length > 0 || ownRrsp?.room != null) && (
        <CraRoomCard
          {...roomProps("RRSP")}
          title={`RRSP contributions (${rrspYear})`}
          tag="Tax-deductible retirement savings"
          infoLabel="RRSP contribution rules"
          infoDescription="Your own room is 18% of last year's earned income, up to the year's dollar limit, less any pension adjustment, plus unused room. Contributions in the first 60 days of a year can count for the year before."
          infoUrl={CRA_URLS.rrspContributing}
          infoLinkLabel="RRSP contributions and your limit (Canada.ca)"
          contributed={rrsp.reduce((sum, r) => sum + Math.round(r.contributed * 100), 0) / 100}
          detail={rrspDates}
          footnote={
            <>
              {summary.rrsp_annual_limit != null && (
                <>
                  The most anyone can add in new room for {rrspYear} is{" "}
                  {formatMoney(summary.rrsp_annual_limit, { cents: false })}.{" "}
                </>
              )}
              <a
                href={CRA_URLS.rrspLimits}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center min-h-11 md:min-h-0 text-accent-subtle underline underline-offset-4"
              >
                RRSP limits (Canada.ca)
              </a>
            </>
          }
          onTrack={canEdit ? () => onTrack("RRSP_ANNUAL") : undefined}
        />
      )}
      {(summary.resp ?? []).map((resp) => (
        <RespCard
          key={resp.account_id}
          resp={resp}
          year={summary.tax_year}
          onTrack={canEdit ? () => onTrack("RESP_ANNUAL", resp.account_id) : undefined}
        />
      ))}
      {unconverted.length > 0 && (
        <p className="md:col-span-2 text-sm text-sub break-words">
          Not included: contributions in {joinNaturally(unconverted)} (no exchange rate yet).
        </p>
      )}
    </div>
  );
};
