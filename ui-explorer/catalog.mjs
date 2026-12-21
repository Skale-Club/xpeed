export const tokenFile = 'src/index.css';

const monza = '00000001-0000-4000-8000-000000000001';
const ferrari = '00000002-0000-4000-8000-000000000001';
const monzaRace = '00000003-0000-4000-8000-000000000002';
const lapA = '00000004-0000-4000-8000-000000000005';
const lapB = '00000004-0000-4000-8000-000000000006';

function screen(id, name, group, file, route, pattern = route.split('?')[0]) {
  return {
    id,
    scenario: id,
    name,
    group,
    file: `src/pages/${file}.tsx`,
    route,
    pattern,
    kind: 'screen',
    fixture: true,
  };
}

export const scenarios = [
  screen('real-dashboard', 'Dashboard', 'Real', 'Index', '/'),
  screen('real-cars', 'Garage', 'Real', 'CarsPage', '/cars'),
  screen('real-history', 'Trip history — list', 'Real', 'HistoryPage', '/history'),
  screen('real-history-calendar', 'Trip history — calendar', 'Real', 'HistoryPage', '/history?view=calendar'),
  screen('real-trip', 'Trip detail', 'Real', 'SessionDetail', '/session/s-3', '/session/:id'),
  screen('real-live', 'Live readings — disconnected', 'Real', 'LivePage', '/live'),
  screen('virtual-overview', 'Overview', 'Virtual', 'SimOverviewPage', '/virtual'),
  screen('virtual-overview-empty', 'Overview — no laps', 'Virtual', 'SimOverviewPage', '/virtual'),
  screen('virtual-sessions', 'Sessions', 'Virtual', 'SimSessionsPage', '/virtual/sessions'),
  screen('virtual-sessions-empty', 'Sessions — empty', 'Virtual', 'SimSessionsPage', '/virtual/sessions'),
  screen('virtual-sessions-loading', 'Sessions — loading', 'Virtual', 'SimSessionsPage', '/virtual/sessions'),
  screen(
    'virtual-session',
    'Session — Monza race',
    'Virtual',
    'SimSessionPage',
    `/virtual/sessions/${monzaRace}`,
    '/virtual/sessions/:id',
  ),
  screen('virtual-tracks', 'Tracks', 'Virtual', 'SimTracksPage', '/virtual/tracks'),
  screen(
    'virtual-track',
    'Track — Monza',
    'Virtual',
    'SimTrackPage',
    `/virtual/tracks/${monza}`,
    '/virtual/tracks/:id',
  ),
  screen('virtual-cars', 'Game cars', 'Virtual', 'SimCarsPage', '/virtual/cars'),
  screen(
    'virtual-car',
    'Game car — Ferrari 499P',
    'Virtual',
    'SimCarPage',
    `/virtual/cars/${ferrari}`,
    '/virtual/cars/:id',
  ),
  screen(
    'virtual-compare',
    'Lap analysis — comparison',
    'Virtual',
    'SimComparePage',
    `/virtual/compare?a=${lapA}&b=${lapB}`,
  ),
  screen(
    'virtual-compare-start',
    'Lap analysis — choose a lap',
    'Virtual',
    'SimComparePage',
    '/virtual/compare',
  ),
];

export const componentFixtures = new Map(
  [
    ['BrandLogo', 'BrandLogo'],
    ['BrandLockup', 'BrandLockup'],
    ['ConfirmDialog', 'ConfirmDialog'],
    ['car/CarPicture', 'CarPicture'],
    ['sim/GameCover', 'GameCover'],
    ['sim/session-bits', 'GameBadge', 'GameName', 'KindBadge', 'PbBadge'],
    ['sim/TrackLayoutThumb', 'TrackLayoutThumb'],
    ['sim/SimCarIdentity', 'SimCarIdentity'],
    ['sim/TrackMap', 'TrackMap'],
    ['trip/QuickGauge', 'QuickGauge'],
    ['trip/WaitingNotice', 'WaitingNotice'],
    ['ui/advanced-fold', 'AdvancedFold'],
    ['ui/badge', 'Badge'],
    ['ui/button', 'Button'],
    ['ui/card', 'Card'],
    ['ui/chip', 'Chip'],
    ['ui/dialog', 'Dialog'],
    ['ui/input', 'Input'],
    ['ui/load-more', 'LoadMore'],
    ['ui/option-select', 'OptionSelect'],
    ['ui/page-header', 'PageHeader'],
    ['ui/pagination', 'Pagination'],
    ['ui/panel', 'Panel'],
    ['ui/progress', 'Progress'],
    ['ui/segmented-control', 'SegmentedControl'],
    ['ui/stat-tile', 'StatTile'],
    ['ui/states', 'EmptyState', 'ErrorState', 'LoadingState'],
    ['ui/status-badge', 'StatusBadge'],
    ['ui/switch', 'Switch'],
    ['ui/tabs', 'Tabs'],
    ['ui/textarea', 'Textarea'],
    ['ui/trend-chip', 'TrendChip'],
  ].map(([file, ...exports]) => [`src/components/${file}.tsx`, new Set(exports)]),
);
