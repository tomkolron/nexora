// Wi-Fi Easy Connect (DPP) setup over an open Bluetooth session: the device
// makes a DPP code, and Android's own "Share Wi-Fi" sheet hands it the
// phone's network. Nothing typed. Used by every Bluetooth Wi-Fi setup flow
// (the QR setup screen, a device's "Wi-Fi setup over Bluetooth").
import { CMIT_CHAR, DPP_CHAR, easyConnect, type BleSession } from '@/lib/ble';

/** How long to wait for the device to make its code. */
const DPP_URI_TIMEOUT_MS = 10_000;

export type EasyConnectResult =
  | { ok: true }
  /** `deviceUnsupported`: its firmware can't do Easy Connect (type the Wi-Fi
   *  instead; the session is still open). Otherwise the session is closed and
   *  `error` says why, or is null when the person closed Android's sheet. */
  | { ok: false; error: string | null; deviceUnsupported?: boolean };

/**
 * `writeIdentity` sends the device who it is and where to connect (its login,
 * broker); this then starts Easy Connect. On anything but `deviceUnsupported`
 * the Bluetooth session is closed (the device keeps listening for Android).
 */
export async function shareWifiWithEasyConnect(
  session: BleSession,
  writeIdentity: (session: BleSession) => Promise<void>,
): Promise<EasyConnectResult> {
  let uri = '';
  try {
    await writeIdentity(session);
    await session.write(CMIT_CHAR, 'dpp', true);
    const until = Date.now() + DPP_URI_TIMEOUT_MS;
    while (Date.now() < until) {
      uri = await session.read(DPP_CHAR);
      if (uri.startsWith('DPP:')) break;
      await new Promise(r => setTimeout(r, 500));
    }
  } catch (e) {
    await session.disconnect().catch(() => {});
    return { ok: false, error: `Couldn’t reach the device (${(e as Error).message ?? e}). Try connecting again.` };
  }
  if (!uri.startsWith('DPP:')) {
    // Older firmware ignores the `dpp` commit and stays ready for typed details.
    return { ok: false, error: null, deviceUnsupported: true };
  }
  await session.disconnect().catch(() => {});
  try {
    const result = await easyConnect(uri);
    return result.ok ? { ok: true } : { ok: false, error: result.error };
  } catch (e) {
    return { ok: false, error: `Couldn’t share your Wi-Fi (${(e as Error).message ?? e}).` };
  }
}
