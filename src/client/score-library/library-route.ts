import { preloadRoute } from "../navigation/preload-route";

export const libraryRoute = preloadRoute(() => import("../routes/choir-page"));
