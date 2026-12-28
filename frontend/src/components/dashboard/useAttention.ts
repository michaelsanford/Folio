import { api } from "../../services/api";
import type { AttentionResponse } from "../../types";
import { useForecastPrefs } from "../../utils/forecastPrefs";
import { sessionEpoch } from "../../utils/session";
import { useFresh } from "../standing/useFresh";

/**
 * The last list of this session, so coming back to the dashboard draws it at
 * once instead of pushing the page down when it arrives again.
 */
let last: { epoch: number; data: AttentionResponse } | null = null;
let requests = 0;

/**
 * What needs attention, asked for again when the forecast choices or `figures`
 * change. Null until there is an answer; a failed refresh keeps the last one.
 */
export function useAttention(figures: unknown): AttentionResponse | null {
  const forecast = useForecastPrefs();
  const { data } = useFresh(
    () => {
      const epoch = sessionEpoch();
      const request = ++requests;
      return api.getAttention(forecast).then((answer) => {
        // Neither an overtaken reply nor one for someone who has signed out is kept.
        if (request === requests && epoch === sessionEpoch()) last = { epoch, data: answer };
        return answer;
      });
    },
    JSON.stringify(forecast),
    figures,
  );
  return data ?? (last?.epoch === sessionEpoch() ? last.data : null);
}
