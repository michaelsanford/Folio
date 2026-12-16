import React, { useCallback, useEffect, useState } from "react";
import { RotateCw, UserX, UserCheck, Trash2 } from "lucide-react";
import type { HouseholdMember, Me, Person, PersonRole } from "../../types";
import { api, errorMessage } from "../../services/api";
import { formatDate } from "../../utils/format";
import { compactSelectClass, iconButton, secondaryButton, sectionHeader, sectionSub } from "../common/ui";
import { Picker, type PickerOption } from "../common/Picker";
import { MemberName } from "../common/MemberName";

interface PeoplePanelProps {
  me: Me | null;
  members: HouseholdMember[];
  /** Changes when someone was added elsewhere (the Household form): reload. */
  refreshKey?: number;
  /** Reload the app's data after a change that affects names or roles. */
  onChanged: () => void;
}

export const ROLE_LABELS: Record<PersonRole, string> = {
  OWNER: "Owner",
  MEMBER: "Can edit",
  VIEWER: "View only",
};

export const ROLE_HINTS: Record<PersonRole, string> = {
  OWNER: "Edits everything and manages who has access",
  MEMBER: "Adds and edits accounts, transactions, budgets and goals",
  VIEWER: "Sees everything, changes nothing",
};

const STATUS_LABELS: Record<Person["status"], string> = {
  INVITED: "Invited",
  ACTIVE: "Active",
  DISABLED: "No access",
};

const inputClass = `${compactSelectClass} max-w-full`;

/**
 * Who can sign in to this household. Everyone can say which household member
 * they are; owners change what people may do, resend invitations, pause and
 * remove them. People are added (and invited) with the Household form. With a
 * single passphrase only the "You are" link is shown.
 */
export const PeoplePanel: React.FC<PeoplePanelProps> = ({ me, members, onChanged, refreshKey = 0 }) => {
  const [people, setPeople] = useState<Person[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // The sign-in waiting on an inline "Remove?" answer.
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.people.list();
      setPeople(res.people);
      setCanManage(res.can_manage_people);
    } catch (err: any) {
      setError(`Couldn’t load who has access. ${errorMessage(err)}`);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const run = async (key: string, action: () => Promise<unknown>, done?: string) => {
    if (busy) return;
    setBusy(key);
    setError(null);
    setNotice(null);
    setConfirmRemove(null);
    try {
      await action();
      if (done) setNotice(done);
      await load();
      onChanged();
    } catch (err: any) {
      setError(`That didn’t work. ${errorMessage(err)}`);
    } finally {
      setBusy(null);
    }
  };

  const linkedTo = (memberId: string, exceptKey: string) =>
    people.find((p) => p.member_id === memberId && p.user_key !== exceptKey && p.status !== "DISABLED");

  /**
   * The members a sign-in can be linked to: an empty choice first, then every
   * member nobody else already is (the current link always stays listed).
   */
  const memberOptions = (exceptKey: string, current: string | null | undefined, emptyLabel: string): PickerOption[] => [
    { value: "", label: emptyLabel },
    ...members
      .filter((m) => m.id === current || !linkedTo(m.id, exceptKey))
      .map((m) => ({ value: m.id, member: m })),
  ];

  const visible = canManage ? people : people.filter((p) => p.status !== "DISABLED");

  return (
    <section aria-labelledby="people-heading" className="space-y-4">
      <div className={sectionHeader}>
        <h3 id="people-heading" className="font-display text-lg font-semibold text-main">
          Sign-ins
        </h3>
        <p className={sectionSub}>
          Link each sign-in to a member so new entries and “Mine” filters know who you are.
        </p>
      </div>

      {error && (
        <div role="alert" className="p-3 rounded-lg bg-negative-subtle text-sm text-negative break-words">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="p-3 rounded-lg bg-surface-subtle text-sm text-sub break-words">
          {notice}
        </div>
      )}

      {/* You */}
      <div className="py-3 flex flex-col sm:flex-row sm:items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-base font-medium text-main">You</div>
          <div className="text-sm text-sub break-words">
            {me?.email || "Signed in with the vault passphrase"}
            {me ? ` · ${ROLE_LABELS[me.role]}` : ""}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm text-sub">
          <span>You are</span>
          <Picker
            variant="inline"
            ariaLabel="Which household member you are"
            value={me?.member_id ?? ""}
            disabled={busy === "me" || members.length === 0}
            onChange={(v) => void run("me", () => api.people.updateMe({ member_id: v || null }))}
            options={memberOptions(
              me?.user_key ?? "",
              me?.member_id,
              members.length === 0 ? "Add a member first" : "Not linked"
            )}
          />
        </div>
      </div>

      {visible.filter((p) => !p.is_me).length > 0 && (
        <ul className="border-t border-subtle divide-y divide-subtle" aria-label="People">
          {visible
            .filter((p) => !p.is_me)
            .map((p) => {
              const name = p.display_name || p.email || "Household member";
              const isBusy = busy === p.user_key;
              return (
                <li
                  key={p.user_key}
                  className={`py-4 flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-3 ${
                    p.status === "DISABLED" ? "opacity-60" : ""
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-base font-medium text-main break-words min-w-0">{name}</span>
                      <span
                        className={`text-xs px-1.5 py-0.5 rounded ${
                          p.status === "ACTIVE" ? "bg-surface-subtle text-sub" : "bg-warning-subtle text-warning"
                        }`}
                      >
                        {STATUS_LABELS[p.status]}
                      </span>
                    </div>
                    <div className="text-sm text-sub break-words">
                      {p.display_name && p.email ? `${p.email} · ` : ""}
                      {p.status === "INVITED"
                        ? `Invited ${formatDate(p.created_at)}${p.invited_by_name ? ` by ${p.invited_by_name}` : ""}`
                        : p.last_sign_in_at
                          ? `Last signed in ${formatDate(p.last_sign_in_at)}`
                          : ROLE_HINTS[p.role]}
                    </div>
                  </div>

                  {canManage ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        aria-label={`What ${name} can do`}
                        className={inputClass}
                        value={p.role}
                        disabled={isBusy || p.status === "DISABLED"}
                        onChange={(e) =>
                          void run(p.user_key, () =>
                            api.people.update(p.user_key, { role: e.target.value as PersonRole })
                          )
                        }
                      >
                        {(Object.keys(ROLE_LABELS) as PersonRole[]).map((r) => (
                          <option key={r} value={r} title={ROLE_HINTS[r]}>
                            {ROLE_LABELS[r]}
                          </option>
                        ))}
                      </select>
                      <Picker
                        variant="inline"
                        ariaLabel={`Household member for ${name}`}
                        value={p.member_id ?? ""}
                        disabled={isBusy || p.status === "DISABLED"}
                        onChange={(v) =>
                          void run(p.user_key, () => api.people.update(p.user_key, { member_id: v || null }))
                        }
                        options={memberOptions(p.user_key, p.member_id, "No member")}
                      />
                      {p.status === "INVITED" && (
                        <button
                          type="button"
                          className={iconButton}
                          disabled={isBusy}
                          title="Send the invitation again"
                          aria-label={`Send ${name}'s invitation again`}
                          onClick={() =>
                            void run(p.user_key, () => api.people.resend(p.user_key), `Invitation sent again to ${name}.`)
                          }
                        >
                          <RotateCw className="w-4 h-4" strokeWidth={1.5} />
                        </button>
                      )}
                      {p.status === "DISABLED" ? (
                        <button
                          type="button"
                          className={iconButton}
                          disabled={isBusy}
                          title="Give access back"
                          aria-label={`Give ${name} access again`}
                          onClick={() => void run(p.user_key, () => api.people.update(p.user_key, { status: "ACTIVE" }))}
                        >
                          <UserCheck className="w-4 h-4" strokeWidth={1.5} />
                        </button>
                      ) : (
                        <button
                          type="button"
                          className={iconButton}
                          disabled={isBusy}
                          title="Pause access (signs them out everywhere)"
                          aria-label={`Pause ${name}'s access`}
                          onClick={() => void run(p.user_key, () => api.people.update(p.user_key, { status: "DISABLED" }))}
                        >
                          <UserX className="w-4 h-4" strokeWidth={1.5} />
                        </button>
                      )}
                      <button
                        type="button"
                        className={`${iconButton} hover:text-negative`}
                        disabled={isBusy}
                        title="Remove their sign-in"
                        aria-label={`Remove ${name}`}
                        onClick={() => setConfirmRemove(p.user_key)}
                      >
                        <Trash2 className="w-4 h-4" strokeWidth={1.5} />
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-sub break-words">
                      <span>{ROLE_LABELS[p.role]}</span>
                      {p.member_name && (
                        <>
                          <span aria-hidden="true">·</span>
                          <MemberName
                            member={
                              members.find((m) => m.id === p.member_id) ?? { id: p.member_id, name: p.member_name }
                            }
                          />
                        </>
                      )}
                    </div>
                  )}
                  {canManage && confirmRemove === p.user_key && (
                    <div
                      role="group"
                      aria-label={`Remove ${name}?`}
                      className="basis-full w-full flex flex-wrap items-center gap-2 text-sm"
                    >
                      <p className="text-main break-words min-w-0 flex-1">
                        Remove {name} from the household? Their sign-in is deleted. What they added stays, with their
                        name on it.
                      </p>
                      <button
                        type="button"
                        className={secondaryButton}
                        disabled={isBusy}
                        onClick={() =>
                          void run(p.user_key, () => api.people.remove(p.user_key), `${name} no longer has access.`)
                        }
                      >
                        {isBusy ? "Removing…" : "Yes, remove"}
                      </button>
                      <button type="button" className={secondaryButton} disabled={isBusy} onClick={() => setConfirmRemove(null)}>
                        Cancel
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
        </ul>
      )}

    </section>
  );
};
