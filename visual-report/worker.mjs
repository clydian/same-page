// Visual fixtures intercept API requests in Playwright. Keep the real page
// routing and shell without compiling unused API handlers on each cold start.
import { isApiPath } from "../src/client/pwa-navigation";
import { serveStaticAppShell } from "../worker/static-assets";
import { appTransition, website } from "../worker/website";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (isApiPath(url.pathname)) return Response.json({ error: "not_found" }, { status: 404 });
    return await website(request, env) ?? appTransition(url, true) ?? serveStaticAppShell(request, env.ASSETS);
  },
};
