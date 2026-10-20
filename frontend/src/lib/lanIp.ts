// A web page can't learn its device's LAN IP, so "this phone" setup is an app
// feature. Same signature as the app's lib/lanIp.ts, which shared code imports.

export async function localLanIp(): Promise<string | null> {
  return null;
}
