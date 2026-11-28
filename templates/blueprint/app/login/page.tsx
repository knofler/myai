// /login — server shell. Decides, from server-only env, whether the Auth0
// button is offered (app/lib/auth0.ts fails closed), then renders the client
// form. Keeping the check here means no AUTH0_* value ever reaches the browser.

import { Suspense } from "react";
import { auth0Configured } from "@/app/lib/auth0";
import { LoginForm } from "./login-form";

export const dynamic = "force-dynamic";

export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginForm auth0Enabled={auth0Configured()} />
    </Suspense>
  );
}
