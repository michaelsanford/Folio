import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../services/api";
import { useSession } from "../../hooks/useSession";
import { sessionEpoch, subscribeSession } from "../../utils/session";
import type { MyContributionRoom } from "../../types";

/**
 * The signed-in person's own contribution room. Private: held in memory only,
 * and forgotten when the session ends or the sign-in is linked to someone else.
 */
export function useMyContributionRoom() {
  const memberId = useSession().me?.member_id ?? null;
  const [room, setRoom] = useState<MyContributionRoom | null>(null);
  const [failed, setFailed] = useState(false);
  const latest = useRef(0);

  const reload = useCallback(async () => {
    const id = ++latest.current;
    const epoch = sessionEpoch();
    const current = () => id === latest.current && epoch === sessionEpoch();
    try {
      const data = await api.myRoom.get();
      if (!current()) return;
      setRoom(data);
      setFailed(false);
    } catch {
      if (!current()) return;
      setRoom(null);
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    setRoom(null);
    void reload();
  }, [reload, memberId]);

  useEffect(() => {
    let epoch = sessionEpoch();
    return subscribeSession(() => {
      if (epoch === sessionEpoch()) return;
      epoch = sessionEpoch();
      latest.current += 1;
      setRoom(null);
    });
  }, []);

  return { room, failed, reload };
}
