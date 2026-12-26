/**
 * @dotmix/compiler-semantic/directives/lower-components-shared — Registry import resolver, attribute readers, and shared branch helpers.
 *
 * The readers live in directive-component-reader.ts and the Switch and Can lowerings in lower-switch.ts
 * and lower-authorization.ts; this module re-exports them so its import path stays the same.
 */

export * from "./directive-component-reader.js";
export * from "./lower-switch.js";
export * from "./lower-authorization.js";
