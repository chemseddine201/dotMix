// entry
import { b } from "./b.js";
export { c } from "./c.js";
export const a = () => import("./lazy.js").then(() => b);
