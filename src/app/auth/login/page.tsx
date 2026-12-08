"use client";

import { authHref, isGateCallback, safeCallbackUrl } from "@/lib/auth-input";
import { signIn } from "next-auth/react";
import { useState, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "@/i18n/link";
import { ArrowLeft, Eye, EyeOff } from "lucide-react";
import { useT } from "@/i18n/client";
import GoogleButton from "../GoogleButton";

function ErrorAlert() {
  const searchParams = useSearchParams();
  const authError = searchParams.get("error");
  const { t } = useT();

  if (!authError) return null;

  let errorMessage = t.auth.oauthError.default;
  if (authError === "OAuthAccountNotLinked") {
    errorMessage = t.auth.login.notLinked;
  } else if (authError === "AccessDenied") {
    errorMessage = t.auth.oauthError.accessDenied;
  }

  return (
    <div className="mb-6 bg-red-50 border border-red-200 text-red-600 px-4 py-3 rounded-md text-sm font-medium text-center shadow-sm">
      {errorMessage}
    </div>
  );
}

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { t } = useT();
  const callbackUrl = safeCallbackUrl(searchParams.get("callbackUrl"));
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  // Came from the sign-up box of a members-only article (its links return to #continue): reading copy instead of the
  // applicant copy. A sign-in from the navbar on an article is an ordinary sign-in.
  const reading = isGateCallback(callbackUrl);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setLoading(true);
    setError(null);

    const formData = new FormData(e.currentTarget);
    const email = formData.get("email") as string;
    const password = formData.get("password") as string;

    try {
    const res = await signIn("credentials", {
      email,
      password,
      redirect: false,
    });

    setLoading(false);

    if (res?.error) {
      setError(t.auth.login.invalid);
    } else {
      router.push(callbackUrl);
      router.refresh();
    }
    } catch { setError(t.auth.login.network); } finally { setLoading(false); }
  }

  const handleOAuthSignIn = (provider: string) => {
    // Through onboarding, as on the sign-up page: a first-time Google user chooses a role, sees the optional consent
    // boxes and is counted as a sign-up; returning users are sent straight on to callbackUrl.
    signIn(provider, { callbackUrl: `/onboarding?callbackUrl=${encodeURIComponent(callbackUrl)}` });
  };

  return (
    <div className="relative min-h-screen bg-gray-50 flex flex-col justify-center pt-44 pb-12 px-4 sm:px-6 lg:px-8">
      <div className="absolute top-28 left-6">
        <Link href="/" className="inline-flex items-center text-sm font-medium text-gray-500 hover:text-gray-900 transition-colors">
          <ArrowLeft className="mr-2 h-4 w-4" />
          {t.auth.backToSite}
        </Link>
      </div>

      <div className="sm:mx-auto sm:w-full sm:max-w-md">
        <h1 className="mt-6 text-center text-3xl font-extrabold text-gray-900 tracking-tight">
          {reading ? t.member.auth.loginTitle : t.auth.login.title}
        </h1>
        <p className="mt-2 text-center text-sm text-gray-600">
          {reading ? t.member.auth.loginSubtitle : t.auth.login.subtitle}
        </p>
      </div>

      <div className="mt-8 sm:mx-auto sm:w-full sm:max-w-md">
        <div className="bg-white py-8 px-5 shadow-sm rounded-2xl sm:px-10 border border-gray-200">

          <Suspense fallback={null}>
            <ErrorAlert />
          </Suspense>

          {!reading && <p className="text-sm text-gray-600 mb-6">{t.auth.newApplicant.a}<Link href="/admissions" className="text-blue-700 underline">{t.auth.newApplicant.link}</Link>{t.auth.newApplicant.b}</p>}
          <form aria-busy={loading} className="space-y-6" onSubmit={onSubmit}>
            <div>
              <label htmlFor="email" className="block text-sm font-medium text-gray-700">{t.auth.email}</label>
              <div className="mt-1">
                <input
                  id="email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  required
                  placeholder={t.auth.emailPlaceholder}
                  className="appearance-none block w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm placeholder-gray-400 focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm"
                />
              </div>
            </div>

            <div>
              <label htmlFor="password" className="block text-sm font-medium text-gray-700">{t.auth.password}</label>
              <div className="mt-1 relative">
                <input
                  id="password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  required
                  className="appearance-none block w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm placeholder-gray-400 focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm pr-10"
                />
                <button
                  type="button"
                  aria-label={showPassword ? t.auth.hidePassword : t.auth.showPassword}
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute inset-y-0 right-0 pr-3 flex items-center text-gray-400 hover:text-gray-500"
                >
                  {showPassword ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
                </button>
              </div>
            </div>

            <Link href={authHref("/auth/recovery", callbackUrl)} className="block text-sm text-blue-700 underline">{t.auth.login.forgot}</Link>
            {error && (
              <div role="alert" className="text-sm font-medium text-red-600">
                {error}
              </div>
            )}

            <div>
              <button
                type="submit"
                disabled={loading}
                className="w-full flex justify-center py-2.5 px-4 border border-transparent rounded-md shadow-sm text-sm font-medium text-white bg-black hover:bg-gray-800 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-black transition-colors disabled:opacity-50"
              >
                {loading ? t.auth.login.submitting : t.auth.login.submit}
              </button>
            </div>
          </form>

          <div className="mt-6 flex flex-col space-y-3">
            <GoogleButton label={t.auth.login.google} onClick={() => handleOAuthSignIn('google')} />
          </div>

          <div className="mt-6 text-center text-sm text-gray-600">
             {t.auth.login.noAccount}{" "}
             <Link
               href={authHref("/auth/register", callbackUrl)}
               className="font-medium text-black hover:underline"
             >
               {t.auth.login.signUp}
             </Link>
          </div>

        </div>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-gray-50 flex items-center justify-center"><div className="w-8 h-8 rounded-full border-4 border-gray-200 border-t-black animate-spin" /></div>}>
      <LoginForm />
    </Suspense>
  );
}
