import { ProblemSyncObserver } from '@/components/ProblemSyncObserver';
import { FuelTrendObserver } from '@/components/FuelTrendObserver';
import React, { Suspense, lazy } from "react";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClientProvider } from "@tanstack/react-query";
import { createBrowserRouter, createRoutesFromElements, RouterProvider, Route, Outlet, Navigate, useLocation, useNavigate } from "react-router-dom";
import LegacySimRedirect from "@/components/LegacySimRedirect";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { CarsProvider } from "@/contexts/CarsContext";
import { SettingsProvider, useSettings } from "@/contexts/SettingsContext";
import { ModesProvider } from "@/contexts/ModesContext";
import { AccountPreferencesSync } from "@/components/AccountPreferencesSync";
import { ModeGate } from "@/components/ModeGate";
import { HandleGate } from "@/components/social/HandleGate";
import { NAV } from "@/lib/mode-nav";
import { ObdScannerProvider } from "@/contexts/ObdScannerContext";
import PrivateRoute from "@/components/PrivateRoute";
import { TermsAcceptance } from '@/components/legal/TermsAcceptance';
import { PageLoader } from "@/components/PageLoader";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { PageRefreshProvider, usePageRefresh } from '@/contexts/PageRefreshContext';
import { VehicleNotificationsProvider } from '@/contexts/VehicleNotificationsContext';
import { useModes } from '@/contexts/ModesContext';

// Lazy imports
const Index = lazy(() => import("./pages/Index"));
const SessionDetail = lazy(() => import("./pages/SessionDetail"));
const HistoryPage = lazy(() => import("./pages/HistoryPage"));
const DeleteAccountPage = lazy(() => import("./pages/DeleteAccountPage"));
const SettingsPage = lazy(() => import("./pages/SettingsPage"));
const CarsPage = lazy(() => import("./pages/CarsPage"));
const OnboardingPage = lazy(() => import("./pages/OnboardingPage"));
const MaintenancePage = lazy(() => import("./pages/MaintenancePage"));
const ScannerPage = lazy(() => import("./pages/ScannerPage"));
const LivePage = lazy(() => import("./pages/LivePage"));
const FuelPage = lazy(() => import("./pages/FuelPage"));
const TrendsPage = lazy(() => import("./pages/TrendsPage"));
const FaultCodesPage = lazy(() => import("./pages/FaultCodesPage"));
const IssuesPage = lazy(() => import("./pages/IssuesPage"));
const SimPage = lazy(() => import("./pages/SimPage"));
const SimComparePage = lazy(() => import("./pages/SimComparePage"));
const SimAppPage = lazy(() => import("./pages/SimAppPage"));
const SimLivePage = lazy(() => import("./pages/SimLivePage"));
const SimConnectPage = lazy(() => import("./pages/SimConnectPage"));
const SimSessionsPage = lazy(() => import("./pages/SimSessionsPage"));
const SimSessionPage = lazy(() => import("./pages/SimSessionPage"));
const SimOverviewPage = lazy(() => import("./pages/SimOverviewPage"));
const SimCarsPage = lazy(() => import("./pages/SimCarsPage"));
const SimTracksPage = lazy(() => import("./pages/SimTracksPage"));
const SimTrackPage = lazy(() => import("./pages/SimTrackPage"));
const SimCarPage = lazy(() => import("./pages/SimCarPage"));
const SocialLeaderboardsPage = lazy(() => import("./pages/SocialLeaderboardsPage"));
const SocialProfilePage = lazy(() => import("./pages/SocialProfilePage"));
const SocialDriverPage = lazy(() => import("./pages/SocialDriverPage"));
const SocialFriendsPage = lazy(() => import("./pages/SocialFriendsPage"));
const SocialPrivacyPage = lazy(() => import("./pages/SocialPrivacyPage"));
const SocialSharePage = lazy(() => import("./pages/SocialSharePage"));
const AdminPage = lazy(() => import("./pages/AdminPage"));
const DesignPage = lazy(() => import("./pages/DesignPage"));
const SharedReport = lazy(() => import("./pages/SharedReport"));
const LoginPage = lazy(() => import("./pages/LoginPage"));
const CompanionPage = lazy(() => import("./pages/CompanionPage"));
const PrivacyPage = lazy(() => import("./pages/PrivacyPage"));
const TermsPage = lazy(() => import("./pages/TermsPage"));
const OAuthAuthorize = lazy(() => import("./pages/OAuthAuthorize"));
const NotFound = lazy(() => import("./pages/NotFound"));

import { queryClient } from '@/lib/query-client';

// One layout route for every signed-in page, so its providers (cars, the
// Bluetooth OBD connection) stay mounted while the user navigates.
const ProtectedScreen = () => {
  const { revision } = usePageRefresh();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  return <ErrorBoundary key={pathname} onGoHome={() => navigate('/')}>
    <Suspense fallback={<PageLoader />}><Outlet key={revision} /></Suspense>
  </ErrorBoundary>;
};

// Watching the trips and the fuel of the person's own car is Real-car work: it runs on the Real side only.
const RealCarObservers = () => {
  const { mode } = useModes();
  return mode === 'real' ? <><ProblemSyncObserver /><FuelTrendObserver /></> : null;
};

const AuthenticatedLayout = () => {
 const { user } = useAuth();
 return (
  <PrivateRoute>
    <TermsAcceptance />
    <CarsProvider key={user?.id}>
      <ObdScannerProvider>
        <VehicleNotificationsProvider><RealCarObservers /><PageRefreshProvider><ProtectedScreen /></PageRefreshProvider></VehicleNotificationsProvider>
      </ObdScannerProvider>
    </CarsProvider>
  </PrivateRoute>
);
};

// The Scanner is for mechanics and enthusiasts: it is there only when "Advanced
// tools" is on in Settings. Otherwise a link or bookmark lands on the Live panel.
const AdvancedToolsRoute = ({ children }: { children: React.ReactNode }) => {
  const { advancedTools } = useSettings();
  return advancedTools ? <>{children}</> : <Navigate to="/live" replace />;
};

const PublicLayout =({ children }: { children: React.ReactNode }) => (
  <Suspense fallback={<PageLoader />}>
    {children}
  </Suspense>
);

const AppProviders = () => (
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <AuthProvider>
        <SettingsProvider>
          <ModesProvider>
            <AccountPreferencesSync />
            <Toaster />
            <ErrorBoundary><Outlet /></ErrorBoundary>
          </ModesProvider>
        </SettingsProvider>
      </AuthProvider>
    </TooltipProvider>
  </QueryClientProvider>
);

// The Virtual screens that exist; the others are placeholders until they are built.
const SIM_SCREENS: Record<string, React.ReactElement> = {
  "/virtual": <SimOverviewPage />,
  "/virtual/sessions": <SimSessionsPage />,
  "/virtual/compare": <SimComparePage />,
  "/virtual/tracks": <SimTracksPage />,
  "/virtual/cars": <SimCarsPage />,
  "/virtual/companion": <SimAppPage />,
  "/virtual/leaderboards": <SocialLeaderboardsPage />,
  "/virtual/friends": <SocialFriendsPage />,
  "/virtual/profile": <SocialProfilePage />,
  "/virtual/privacy": <SocialPrivacyPage />,
};

const router = createBrowserRouter(createRoutesFromElements(
  <Route element={<AppProviders />}>
    {/* Old /sim addresses (Companion 0.2.0, saved links) move to the new ones. */}
    <Route path="/sim" element={<LegacySimRedirect />} />
    <Route path="/sim/*" element={<LegacySimRedirect />} />

    {/* Public Routes */}
    <Route path="/login" element={<PublicLayout><LoginPage /></PublicLayout>} />
    {/* The public page of the Windows app (download, steps, games): no sign-in. */}
    <Route path="/companion" element={<PublicLayout><CompanionPage /></PublicLayout>} />
    {/* The legal texts: public, no sign-in. */}
    <Route path="/delete-account" element={<PublicLayout><DeleteAccountPage /></PublicLayout>} />
    <Route path="/privacy" element={<PublicLayout><PrivacyPage /></PublicLayout>} />
    <Route path="/terms" element={<PublicLayout><TermsPage /></PublicLayout>} />
    {/* A shared lap or session: open to anybody with the link, signed in or not. */}
    <Route path="/s/:token" element={<PublicLayout><SocialSharePage /></PublicLayout>} />
    <Route path="/reset-password" element={<Navigate to="/login?entrar" replace />} />
    {/* A new phone number gets an account at sign-in, so sign-up is the same page. */}
    <Route path="/signup" element={<Navigate to="/login?entrar" replace />} />

    {/* Protected Routes */}
    <Route element={<AuthenticatedLayout />}>
      {/* Real: the person's own car. Everyone has it unless they turned it off. */}
      <Route element={<ModeGate mode="real" />}>
        <Route path="/" element={<Index />} />
        <Route path="/session/:id" element={<SessionDetail />} />
        <Route path="/history" element={<HistoryPage />} />
        <Route path="/cars" element={<CarsPage />} />
        <Route path="/scanner" element={<AdvancedToolsRoute><ScannerPage /></AdvancedToolsRoute>} />
        <Route path="/live" element={<LivePage />} />
        <Route path="/fuel" element={<FuelPage />} />
        <Route path="/trends" element={<TrendsPage />} />
        <Route path="/codes" element={<FaultCodesPage />} />
        <Route path="/maintenance" element={<MaintenancePage />} />
        <Route path="/issues" element={<IssuesPage />} />
      </Route>
      {/* Virtual: racing games, only for someone who chose it. */}
      <Route element={<ModeGate mode="virtual" />}>
      {/* The username comes first: someone who still has the generated placeholder chooses one before any Virtual screen. */}
      <Route element={<HandleGate />}>
        {NAV.virtual.map((item) => <Route key={item.to} path={item.to} element={SIM_SCREENS[item.to] ?? <SimPage />} />)}
        {/* One session, and a lap's analysis (opened from a lap): no menu entry of their own (Sessions stays highlighted). */}
        <Route path="/virtual/sessions/:id" element={<SimSessionPage />} />
        <Route path="/virtual/compare" element={<SimComparePage />} />
        {/* One track, one car: likewise (Tracks and Game cars stay highlighted). */}
        <Route path="/virtual/tracks/:id" element={<SimTrackPage />} />
        <Route path="/virtual/cars/:id" element={<SimCarPage />} />
        {/* A driver's page (reached from the leaderboards and the friends lists). */}
        <Route path="/virtual/drivers/:handle" element={<SocialDriverPage />} />
        {/* Profile and Privacy are reached from Settings, not from the menu: they need routes of their own. */}
        {/* The Companion page: reached from Settings (and from the links that invite to connect), not from the menu. */}
        <Route path="/virtual/companion" element={<SimAppPage />} />
        {/* The phone view: the Companion's dashboard, live, full screen (opened from the Companion page). */}
        <Route path="/virtual/live" element={<SimLivePage />} />
        <Route path="/virtual/profile" element={<SocialProfilePage />} />
        <Route path="/virtual/privacy" element={<SocialPrivacyPage />} />
      </Route>
      </Route>
      {/* Shared by both modes. */}
      <Route path="/companion/connect/:id" element={<SimConnectPage />} />
      <Route path="/onboarding" element={<OnboardingPage />} />
      <Route path="/admin" element={<AdminPage />} />
      <Route path="/admin/design" element={<DesignPage />} />
      <Route path="/settings" element={<SettingsPage />} />
    </Route>

    {/* OAuth 2.1 authorization endpoint */}
    <Route path="/oauth/authorize" element={<PublicLayout><OAuthAuthorize /></PublicLayout>} />

    {/* Public shared diagnostic report */}
    <Route path="/share/:id" element={<PublicLayout><SharedReport /></PublicLayout>} />

    {/* 404 */}
    <Route path="*" element={<PublicLayout><NotFound /></PublicLayout>} />
  </Route>
));
const App = () => <RouterProvider router={router} />;

export default App;
