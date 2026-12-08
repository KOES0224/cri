"use client";

import Link from "@/i18n/link";
import { useSession, signOut } from "next-auth/react";
import { Menu, X, ArrowRight, UserCircle } from "lucide-react";
import { useState, useEffect, useRef, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { getGlobalUnreadCount } from "@/app/actions/messages";
import { useT } from "@/i18n/client";
import LanguageToggle from "./LanguageToggle";
import WebinarBanner from "./WebinarBanner";

/** Pages a sign-in should not return to: the home page (the dashboard is more useful) and the account flow itself. */
const NO_RETURN = /^\/(?:ko\/?)?$|^\/(?:auth|onboarding|unsubscribe)(?:\/|$)/;

/**
 * "Sign in" comes back to the page it was opened from (e.g. a members-only article). Read from the address bar, so /ko
 * pages keep their prefix; the server render (and hydration) use the plain link. Client navigation re-renders the
 * navbar through usePathname, which reads the address again. The mobile menu's "Sign in to portal" goes to the portal,
 * as it says. Neither counts as the members-only box (that one returns to #continue, see isGateCallback).
 */
function subscribeToHistory(onChange: () => void) {
  window.addEventListener("popstate", onChange);
  return () => window.removeEventListener("popstate", onChange);
}
function signInHereHref() {
  const { pathname, search } = window.location;
  return NO_RETURN.test(pathname) ? "/auth/login" : `/auth/login?callbackUrl=${encodeURIComponent(`${pathname}${search}`)}`;
}

export default function Navbar({ bannerVisible = false }: { bannerVisible?: boolean }) {
  const { data: session } = useSession();
  const { t } = useT();
  const [isOpen, setIsOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [globalUnread, setGlobalUnread] = useState(0);
  const menuButton = useRef<HTMLButtonElement>(null);
  const pathname = usePathname();
  const signInHref = useSyncExternalStore(subscribeToHistory, signInHereHref, () => "/auth/login");
  
  useEffect(() => { setIsOpen(false); }, [pathname]);
  useEffect(() => {
    if (!isOpen) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setIsOpen(false); menuButton.current?.focus(); }
    };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [isOpen]);

  useEffect(() => {
    const handleScroll = () => {
      setScrolled(window.scrollY > 20);
    };
    handleScroll(); // Execute immediately on mount to secure exact scroll position
    window.addEventListener("scroll", handleScroll, { passive: true });

    // Fetch notifications if logged in
    let isActive = true;
    if (session?.user) {
      getGlobalUnreadCount().then(count => {
        if (isActive) setGlobalUnread(count);
      });
    }

    return () => {
      window.removeEventListener("scroll", handleScroll);
      isActive = false;
    };
  }, [session]);

  const navTextClass = "text-gray-700 hover:text-black";
  const logoClass = "text-gray-900";

  return (
    <nav aria-label="Main navigation" className="fixed top-0 w-full z-50">
      <WebinarBanner initialVisible={bannerVisible} />
      <div className={`max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 transition-all duration-300 ${scrolled ? "py-4" : "py-6"}`}>
        <div className={`flex items-center justify-between rounded-2xl px-6 py-3 transition-colors duration-300 bg-white/95 shadow-lg shadow-black/5 ring-1 ring-black/5 backdrop-blur-xl`}>
          
          <div className="flex items-center">
            <Link href="/" className={`text-2xl font-black tracking-tighter ${logoClass}`}>
              CRI.
            </Link>
            
            <div className="hidden lg:flex items-center ml-8 xl:ml-12 space-x-4 xl:space-x-6">
              <Link href="/about" className={`text-sm font-semibold transition-colors ${navTextClass}`}>
                {t.nav.about}
              </Link>
              <Link href="/research" className={`text-sm font-semibold transition-colors ${navTextClass}`}>
                {t.nav.research}
              </Link>
              <Link href="/projects" className={`text-sm font-semibold transition-colors ${navTextClass}`}>
                {t.nav.projects}
              </Link>
              <Link href="/intern" className={`text-sm font-semibold transition-colors ${navTextClass}`}>
                {t.nav.intern}
              </Link>
              <Link href="/success" className={`text-sm font-semibold transition-colors whitespace-nowrap ${navTextClass}`}>
                {t.nav.success}
              </Link>
              <Link href="/blog" className={`text-sm font-semibold transition-colors ${navTextClass}`}>
                {t.nav.blog}
              </Link>
              <Link href="/contact" className={`text-sm font-semibold transition-colors ${navTextClass}`}>
                {t.nav.contact}
              </Link>
            </div>
          </div>

          <div className="hidden lg:flex items-center space-x-4 whitespace-nowrap">
            <LanguageToggle />
            {session ? (
              <div className="flex items-center space-x-3 bg-gray-50/80 backdrop-blur-md rounded-full p-1 pr-4 border border-gray-200">
                <Link href="/dashboard" aria-label={t.nav.openDashboard} className="relative flex items-center justify-center h-8 w-8 rounded-full bg-white shadow-sm border border-gray-100 text-blue-600 hover:ring-2 hover:ring-blue-100 transition-all">
                  <UserCircle className="w-5 h-5" />
                  {globalUnread > 0 && (
                    <span className="absolute -top-1 -right-1 flex h-3 w-3">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75"></span>
                      <span className="relative inline-flex rounded-full h-3 w-3 bg-blue-600 border-2 border-white"></span>
                    </span>
                  )}
                </Link>
                <Link href="/dashboard" className="text-sm font-semibold text-gray-700 hover:text-black transition-colors">
                  {t.nav.dashboard}
                </Link>
                <div className="w-px h-4 bg-gray-300 mx-2"></div>
                <button onClick={() => signOut()} className="text-sm font-medium text-red-500 hover:text-red-700 transition-colors click-press">
                  {t.nav.signOut}
                </button>
              </div>
            ) : (
              <div className="flex items-center space-x-4">
                <Link href={signInHref} className={`text-sm font-semibold transition-colors ${navTextClass}`}>
                  {t.nav.signIn}
                </Link>
                <Link
                  href="/research#open-programs"
                  className={`group relative inline-flex items-center justify-center px-6 py-2.5 text-sm font-semibold rounded-full overflow-hidden hover-lift click-press transition-all text-white bg-black hover:bg-gray-800`}
                >
                  <span className="relative flex items-center">
                    {t.nav.applyNow} <ArrowRight className="ml-2 w-4 h-4 group-hover:translate-x-1 transition-transform" />
                  </span>
                </Link>
              </div>
            )}
          </div>

          <div className="flex items-center lg:hidden">
            <button
              ref={menuButton}
              aria-label={isOpen ? t.nav.closeMenu : t.nav.openMenu}
              aria-expanded={isOpen}
              aria-controls="mobile-navigation"
              onClick={() => setIsOpen(!isOpen)}
              className="p-2 -mr-2 rounded-lg transition-colors text-gray-700 hover:text-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              {isOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
            </button>
          </div>
        </div>
      </div>

      {/* Mobile menu */}
      {isOpen && (
        <div id="mobile-navigation" onClick={(event) => { if ((event.target as HTMLElement).closest("a")) setIsOpen(false); }} className="absolute top-full left-0 w-full px-4 mt-2 max-h-[calc(100dvh-110px)] overflow-y-auto">
          <div className="p-4 bg-white/95 backdrop-blur-xl border border-gray-200 shadow-2xl rounded-2xl flex flex-col space-y-3">
            <Link href="/about" className="text-sm font-semibold text-gray-800 px-2 py-3 rounded-lg hover:bg-gray-50">{t.nav.about}</Link>
            <Link href="/research" className="text-sm font-semibold text-gray-800 px-2 py-3 rounded-lg hover:bg-gray-50">{t.nav.research}</Link>
            <Link href="/projects" className="text-sm font-semibold text-gray-800 px-2 py-3 rounded-lg hover:bg-gray-50">{t.nav.projects}</Link>
            <Link href="/intern" className="text-sm font-semibold text-gray-800 px-2 py-3 rounded-lg hover:bg-gray-50">{t.nav.intern}</Link>
            <Link href="/success" className="text-sm font-semibold text-gray-800 px-2 py-3 rounded-lg hover:bg-gray-50">{t.nav.success}</Link>
            <Link href="/blog" className="text-sm font-semibold text-gray-800 px-2 py-3 rounded-lg hover:bg-gray-50">{t.nav.blog}</Link>
            <Link href="/contact" className="text-sm font-semibold text-gray-800 px-2 py-3 rounded-lg hover:bg-gray-50">{t.nav.contact}</Link>
            <div className="h-px bg-gray-100 my-2"></div>
            <LanguageToggle className="px-2 py-1" />
            <div className="h-px bg-gray-100 my-2"></div>
            {session ? (
              <>
                <Link href="/dashboard" className="text-sm font-semibold text-blue-600 p-2 rounded-lg bg-blue-50/50 hover:bg-blue-50">{t.nav.dashboard}</Link>
                <button onClick={() => signOut()} className="text-left text-sm font-semibold text-red-600 p-2 rounded-lg hover:bg-red-50">{t.nav.signOut}</button>
              </>
            ) : (
              <>
                <Link href="/research#open-programs" className="flex items-center justify-center p-3 text-sm font-semibold text-white bg-black rounded-xl">
                  {t.nav.applyNow}
                </Link>
                <Link href="/auth/login" className="flex items-center justify-center p-3 text-sm font-semibold text-gray-800 border border-gray-200 rounded-xl hover:bg-gray-50">
                  {t.nav.signInPortal}
                </Link>
              </>
            )}
          </div>
        </div>
      )}
    </nav>
  );
}
