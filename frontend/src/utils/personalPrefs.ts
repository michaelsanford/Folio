import { setAvatarPref } from "./avatarPref";
import { setAboutMe } from "./aboutMe";
import { setHiddenAccounts } from "./dashboardFilter";
import { setForecastPrefs } from "./forecastPrefs";
import { setNavOrder } from "./navPrefs";
import { setTableColumns } from "./tableColumnsPref";

/**
 * Forgets the choices this browser keeps for one person. They come back from
 * their profile at the next sign-in; the next person must not start from them.
 * Theme, type, number format and the remembered email belong to the device and stay.
 */
export function clearPersonalPrefs(): void {
  setAvatarPref(null);
  setHiddenAccounts([]);
  setTableColumns({});
  setAboutMe({});
  setForecastPrefs({});
  setNavOrder(null);
}
