import { createAuth } from "@dotmix/runtime/directives";
import { signal } from "@dotmix/runtime/core";

export const currentAccount = signal<string | null>(null);

export const accountAuth = createAuth({
  guards: { web: () => currentAccount() },
  hasRole: (account, role) => role === "admin" && account === "Alex"
});
