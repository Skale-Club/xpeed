import { lazy, useState, type ComponentType, type ReactNode } from 'react';
import { Link, Route, Routes } from 'react-router-dom';
import { CalendarDays, Car, Gauge, Plus, Route as RouteIcon, Timer, Trash2 } from 'lucide-react';

import { BrandLogo } from '@/components/BrandLogo';
import { BrandLockup } from '@/components/BrandLockup';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { CarPicture } from '@/components/car/CarPicture';
import { GameCover } from '@/components/sim/GameCover';
import { GameBadge, GameName, KindBadge, PbBadge } from '@/components/sim/session-bits';
import { SimCarIdentity } from '@/components/sim/SimCarIdentity';
import { TrackLayoutThumb } from '@/components/sim/TrackLayoutThumb';
import { TrackMap } from '@/components/sim/TrackMap';
import { QuickGauge } from '@/components/trip/QuickGauge';
import { WaitingNotice } from '@/components/trip/WaitingNotice';
import { AdvancedFold } from '@/components/ui/advanced-fold';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LoadMore } from '@/components/ui/load-more';
import { OptionSelect } from '@/components/ui/option-select';
import { PageHeader } from '@/components/ui/page-header';
import { Pagination } from '@/components/ui/pagination';
import { Panel } from '@/components/ui/panel';
import { Progress } from '@/components/ui/progress';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { StatGrid, StatTile } from '@/components/ui/stat-tile';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { StatusBadge } from '@/components/ui/status-badge';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { TrendChip } from '@/components/ui/trend-chip';
import { circle, makeLayout } from '@/lib/sim/demo/track-fixture';

const RealDashboard = lazy(() => import('@/pages/Index'));
const RealCars = lazy(() => import('@/pages/CarsPage'));
const RealHistory = lazy(() => import('@/pages/HistoryPage'));
const RealTrip = lazy(() => import('@/pages/SessionDetail'));
const RealLive = lazy(() => import('@/pages/LivePage'));
const VirtualOverview = lazy(() => import('@/pages/SimOverviewPage'));
const VirtualSessions = lazy(() => import('@/pages/SimSessionsPage'));
const VirtualSession = lazy(() => import('@/pages/SimSessionPage'));
const VirtualTracks = lazy(() => import('@/pages/SimTracksPage'));
const VirtualTrack = lazy(() => import('@/pages/SimTrackPage'));
const VirtualCars = lazy(() => import('@/pages/SimCarsPage'));
const VirtualCar = lazy(() => import('@/pages/SimCarPage'));
const VirtualCompare = lazy(() => import('@/pages/SimComparePage'));

export const screenFixtures: Record<string, ComponentType> = {
  'real-dashboard': RealDashboard,
  'real-cars': RealCars,
  'real-history': RealHistory,
  'real-history-calendar': RealHistory,
  'real-trip': RealTrip,
  'real-live': RealLive,
  'virtual-overview': VirtualOverview,
  'virtual-overview-empty': VirtualOverview,
  'virtual-sessions': VirtualSessions,
  'virtual-sessions-empty': VirtualSessions,
  'virtual-sessions-loading': VirtualSessions,
  'virtual-session': VirtualSession,
  'virtual-tracks': VirtualTracks,
  'virtual-track': VirtualTrack,
  'virtual-cars': VirtualCars,
  'virtual-car': VirtualCar,
  'virtual-compare': VirtualCompare,
  'virtual-compare-start': VirtualCompare,
};

export function FixtureScreen({ scenario }: { scenario: string }) {
  if (!Object.prototype.hasOwnProperty.call(screenFixtures, scenario)) {
    throw new Error(`Unknown Xpeed preview: ${scenario}`);
  }
  return (
    <Routes>
      <Route path="/" element={<RealDashboard />} />
      <Route path="/cars" element={<RealCars />} />
      <Route path="/history" element={<RealHistory />} />
      <Route path="/session/:id" element={<RealTrip />} />
      <Route path="/live" element={<RealLive />} />
      <Route path="/virtual" element={<VirtualOverview />} />
      <Route path="/virtual/sessions" element={<VirtualSessions />} />
      <Route path="/virtual/sessions/:id" element={<VirtualSession />} />
      <Route path="/virtual/tracks" element={<VirtualTracks />} />
      <Route path="/virtual/tracks/:id" element={<VirtualTrack />} />
      <Route path="/virtual/cars" element={<VirtualCars />} />
      <Route path="/virtual/cars/:id" element={<VirtualCar />} />
      <Route path="/virtual/compare" element={<VirtualCompare />} />
      <Route
        path="*"
        element={
          <Sample>
            <EmptyState
              title="Preview unavailable"
              description="This route has no local Xpeed fixture."
              action={
                <Button asChild variant="outline">
                  <Link to="/">Return to the sample dashboard</Link>
                </Button>
              }
            />
          </Sample>
        }
      />
    </Routes>
  );
}

const monzaId = '00000001-0000-4000-8000-000000000001';
const games = ['lmu', 'ac', 'acevo'] as const;

function Sample({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return (
    <main className={`mx-auto space-y-4 p-4 sm:p-6 ${wide ? 'max-w-4xl' : 'max-w-lg'}`}>{children}</main>
  );
}

function GameCoverFixture() {
  return (
    <Sample>
      <div className="flex flex-wrap gap-3">
        {games.map((game) => (
          <div key={game} className="space-y-2">
            <GameCover game={game} className="w-16" testId={`cover-${game}`} />
            <div>
              <GameBadge game={game} cover={false} />
            </div>
          </div>
        ))}
        <div className="space-y-2">
          <GameCover game="fixture-unknown" className="w-16" testId="cover-unavailable" />
          <p className="text-sm text-muted-foreground">Cover unavailable</p>
        </div>
      </div>
    </Sample>
  );
}

function TrackLayoutThumbFixture() {
  return (
    <Sample>
      <div className="flex items-center gap-3">
        <TrackLayoutThumb trackId={monzaId} name="Monza" />
        <span>Monza</span>
      </div>
      <div className="flex items-center gap-3">
        <TrackLayoutThumb trackId={null} name="Layout unavailable" />
        <span>Layout unavailable</span>
      </div>
    </Sample>
  );
}

const practiceCircuit = makeLayout({
  name: 'Practice circuit',
  points: circle(85, 72).map(([x, z]) => [x * 1.6 + Math.sin(z / 19) * 24, z]),
  width: 6,
  ideal: true,
  closed: true,
});

const practiceLap = {
  points: Array.from(practiceCircuit.centerline.x, (x, index): [number, number] => [
    x + 1,
    practiceCircuit.centerline.z[index] - 1,
  ]),
  minX: Math.min(...practiceCircuit.centerline.x) + 1,
  maxX: Math.max(...practiceCircuit.centerline.x) + 1,
  minZ: Math.min(...practiceCircuit.centerline.z) - 1,
  maxZ: Math.max(...practiceCircuit.centerline.z) - 1,
};

function TrackMapFixture() {
  const [cursor, setCursor] = useState({ x: practiceLap.points[0][0], z: practiceLap.points[0][1] });
  return (
    <Sample wide>
      <TrackMap lap={practiceLap} layout={practiceCircuit} cursor={cursor} onPick={setCursor} />
    </Sample>
  );
}

function QuickGaugeFixture() {
  return (
    <Sample>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <QuickGauge value={88} min={40} max={120} unit="°C" label="Coolant" tone="success" status="Normal" />
        <QuickGauge value={112} min={40} max={120} unit="°C" label="Coolant" tone="warn" status="Hot" />
        <QuickGauge value={null} max={180} unit="km/h" label="Speed" />
      </div>
    </Sample>
  );
}

function WaitingNoticeFixture() {
  const [disconnected, setDisconnected] = useState(false);
  return (
    <Sample>
      {disconnected ? (
        <EmptyState
          icon={Gauge}
          title="Adapter disconnected"
          action={<Button onClick={() => setDisconnected(false)}>Reset sample</Button>}
        />
      ) : (
        <WaitingNotice status="waiting" alwaysOn={false} onDisconnect={() => setDisconnected(true)} />
      )}
    </Sample>
  );
}

function AdvancedFoldFixture() {
  return (
    <Sample>
      <AdvancedFold
        title="Advanced tools"
        hint="Sector times and recorded conditions"
        testId="sample-advanced-fold"
      >
        <StatGrid columns={{ sm: 3 }}>
          <StatTile label="Sector 1" value="33.118" unit="s" />
          <StatTile label="Sector 2" value="34.574" unit="s" />
          <StatTile label="Sector 3" value="31.756" unit="s" />
        </StatGrid>
      </AdvancedFold>
    </Sample>
  );
}

function ButtonFixture() {
  const [choice, setChoice] = useState('');
  return (
    <Sample>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => setChoice('Primary action')}>
          <Plus /> Add vehicle
        </Button>
        <Button variant="outline" onClick={() => setChoice('Outline action')}>
          View details
        </Button>
        <Button variant="secondary" size="sm" onClick={() => setChoice('Secondary action')}>
          Save draft
        </Button>
        <Button
          variant="destructive"
          size="icon"
          aria-label="Remove sample"
          onClick={() => setChoice('Destructive action')}
        >
          <Trash2 />
        </Button>
        <Button disabled>Unavailable</Button>
      </div>
      {choice && (
        <p role="status" className="text-sm text-muted-foreground">
          {choice} selected
        </p>
      )}
    </Sample>
  );
}

function ChipFixture() {
  const [selected, setSelected] = useState(true);
  const [removed, setRemoved] = useState(false);
  return (
    <Sample>
      <div className="flex flex-wrap gap-2">
        <Chip selected={selected} onClick={() => setSelected(!selected)}>
          Recent
        </Chip>
        {removed ? (
          <Button variant="ghost" size="sm" onClick={() => setRemoved(false)}>
            Restore filter
          </Button>
        ) : (
          <Chip
            selected
            icon={<RouteIcon />}
            onRemove={() => setRemoved(true)}
            removeLabel="Remove track filter"
          >
            Monza
          </Chip>
        )}
        <Chip size="sm">All games</Chip>
      </div>
    </Sample>
  );
}

function ConfirmDialogFixture() {
  const [open, setOpen] = useState(false);
  const [removed, setRemoved] = useState(false);
  return (
    <Sample>
      <Button variant="outline" onClick={() => setOpen(true)}>
        Remove sample trip
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Remove this trip?"
        description="The selection changes inside this preview."
        confirmLabel="Remove trip"
        onConfirm={() => setRemoved(true)}
      />
      {removed && (
        <p role="status" className="text-sm text-muted-foreground">
          Sample trip removed
        </p>
      )}
    </Sample>
  );
}

function DialogFixture() {
  return (
    <Sample>
      <Dialog>
        <DialogTrigger asChild>
          <Button>View trip details</Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Trip details</DialogTitle>
            <DialogDescription>A 24 km drive in the sample vehicle.</DialogDescription>
          </DialogHeader>
          <DialogClose asChild>
            <Button variant="outline">Done</Button>
          </DialogClose>
        </DialogContent>
      </Dialog>
    </Sample>
  );
}

function LoadMoreFixture() {
  const [items, setItems] = useState(12);
  return (
    <Sample>
      <p role="status" className="text-sm">
        Showing {items} of 36 sessions
      </p>
      <LoadMore hasNextPage={items < 36} isFetchingNextPage={false} onClick={() => setItems(items + 12)} />
    </Sample>
  );
}

function OptionSelectFixture() {
  const [game, setGame] = useState('');
  return (
    <Sample>
      <OptionSelect
        label="Game"
        value={game}
        onChange={setGame}
        emptyLabel="All games"
        options={[
          { value: 'lmu', label: 'Le Mans Ultimate' },
          { value: 'ac', label: 'Assetto Corsa', group: 'Assetto Corsa' },
          { value: 'acevo', label: 'Assetto Corsa EVO', group: 'Assetto Corsa' },
        ]}
      />
    </Sample>
  );
}

function PaginationFixture() {
  const [page, setPage] = useState(2);
  return (
    <Sample>
      <Pagination page={page} pageCount={5} total={47} pageSize={10} showJump onPageChange={setPage} />
    </Sample>
  );
}

function SegmentedControlFixture() {
  const [view, setView] = useState<'list' | 'calendar'>('list');
  return (
    <Sample>
      <SegmentedControl
        aria-label="History view"
        options={[
          { value: 'list', label: 'List', icon: RouteIcon },
          { value: 'calendar', label: 'Calendar', icon: CalendarDays },
        ]}
        value={view}
        onChange={setView}
      />
    </Sample>
  );
}

function StatTileFixture() {
  return (
    <Sample wide>
      <StatGrid columns={{ sm: 3 }}>
        <StatTile
          label="Best lap"
          value="1:39.448"
          hint="New personal best"
          size="feature"
          tone="brand"
          icon={Timer}
          trend={{ direction: 'down', label: '0.352 seconds faster', meaning: 'good', text: '0.352 s' }}
        />
        <StatTile label="Distance" value="24.4" unit="km" size="feature" icon={RouteIcon} />
        <StatTile label="Average speed" value="" loading size="feature" icon={Gauge} />
      </StatGrid>
    </Sample>
  );
}

function TabsFixture() {
  return (
    <Sample>
      <Tabs defaultValue="overview">
        <TabsList aria-label="Trip details">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="details">Details</TabsTrigger>
        </TabsList>
        <TabsContent value="overview">
          <Panel title="Trip overview">24 km driven in 34 minutes.</Panel>
        </TabsContent>
        <TabsContent value="details">
          <Panel title="Trip details">Coolant peaked at 94 °C.</Panel>
        </TabsContent>
      </Tabs>
    </Sample>
  );
}

function ErrorStateFixture() {
  const [retried, setRetried] = useState(false);
  return (
    <Sample>
      {retried ? (
        <p role="status" className="text-sm text-muted-foreground">
          The sample recovered.
        </p>
      ) : (
        <ErrorState description="The sample trip could not be loaded." onRetry={() => setRetried(true)} />
      )}
    </Sample>
  );
}

export const componentFixtures: Record<string, ComponentType> = {
  BrandLogo: () => (
    <Sample>
      <div className="flex items-center gap-4">
        <BrandLogo className="h-16 w-16" />
        <BrandLogo alt="" />
      </div>
    </Sample>
  ),
  BrandLockup: () => (
    <Sample>
      <BrandLockup />
    </Sample>
  ),
  ConfirmDialog: ConfirmDialogFixture,
  CarPicture: () => (
    <Sample>
      <CarPicture
        car={{
          name: '2010 Toyota Prius',
          make: 'Toyota',
          model: 'Prius',
          year: 2010,
          body_type: 'hatchback',
        }}
      />
    </Sample>
  ),
  GameCover: GameCoverFixture,
  GameBadge: () => (
    <Sample>
      <div className="flex flex-wrap gap-2">
        {games.map((game) => (
          <GameBadge key={game} game={game} />
        ))}
      </div>
    </Sample>
  ),
  GameName: () => (
    <Sample>
      {games.map((game) => (
        <div key={game}>
          <GameName game={game} />
        </div>
      ))}
    </Sample>
  ),
  KindBadge: () => (
    <Sample>
      <div className="flex flex-wrap gap-2">
        <KindBadge kind="practice" />
        <KindBadge kind="qualifying" />
        <KindBadge kind="race" />
      </div>
    </Sample>
  ),
  PbBadge: () => (
    <Sample>
      <div className="flex items-center gap-2">
        <span className="font-mono">1:39.448</span>
        <PbBadge title="New personal best" />
      </div>
    </Sample>
  ),
  TrackLayoutThumb: TrackLayoutThumbFixture,
  SimCarIdentity: () => (
    <Sample>
      <div>
        <SimCarIdentity name="Ferrari 499P" />
      </div>
      <div>
        <SimCarIdentity name="Audi R8 V10 performance quattro" size="line" />
      </div>
    </Sample>
  ),
  TrackMap: TrackMapFixture,
  QuickGauge: QuickGaugeFixture,
  WaitingNotice: WaitingNoticeFixture,
  AdvancedFold: AdvancedFoldFixture,
  Badge: () => (
    <Sample>
      <div className="flex flex-wrap gap-2">
        <Badge>Record</Badge>
        <Badge variant="outline">Practice</Badge>
        <Badge variant="muted">Archived</Badge>
      </div>
    </Sample>
  ),
  Button: ButtonFixture,
  Card: () => (
    <Sample>
      <Card>
        <CardHeader>
          <CardTitle>Evening drive</CardTitle>
          <CardDescription>2010 Toyota Prius</CardDescription>
        </CardHeader>
        <CardContent>24 km · 34 minutes</CardContent>
      </Card>
    </Sample>
  ),
  Chip: ChipFixture,
  Dialog: DialogFixture,
  Input: () => (
    <Sample>
      <Label htmlFor="car-nickname">Vehicle name</Label>
      <Input id="car-nickname" defaultValue="2010 Toyota Prius" />
    </Sample>
  ),
  LoadMore: LoadMoreFixture,
  OptionSelect: OptionSelectFixture,
  PageHeader: () => (
    <Sample>
      <PageHeader
        icon={Car}
        title="Garage"
        size="lg"
        description="Manage the vehicles used for your trips."
        actions={
          <Button>
            <Plus /> Add vehicle
          </Button>
        }
      />
    </Sample>
  ),
  Pagination: PaginationFixture,
  Panel: () => (
    <Sample>
      <Panel variant="feature" title="Recent activity" description="Last 7 days" icon={RouteIcon}>
        Three drives recorded.
      </Panel>
    </Sample>
  ),
  Progress: () => (
    <Sample>
      <Progress value={64} aria-label="Import progress" />
    </Sample>
  ),
  SegmentedControl: SegmentedControlFixture,
  StatTile: StatTileFixture,
  EmptyState: () => (
    <Sample>
      <EmptyState icon={RouteIcon} title="No trips yet" description="A completed drive will appear here." />
    </Sample>
  ),
  ErrorState: ErrorStateFixture,
  LoadingState: () => (
    <Sample>
      <LoadingState variant="list" rows={3} label="Loading trips" />
    </Sample>
  ),
  StatusBadge: () => (
    <Sample>
      <div className="flex flex-wrap gap-2">
        <StatusBadge tone="success">Normal</StatusBadge>
        <StatusBadge tone="warn">Check soon</StatusBadge>
        <StatusBadge tone="critical">Needs attention</StatusBadge>
        <StatusBadge tone="neutral">Disconnected</StatusBadge>
      </div>
    </Sample>
  ),
  Switch: () => (
    <Sample>
      <div className="flex items-center gap-3">
        <Switch id="speed-units" defaultChecked />
        <Label htmlFor="speed-units">Show metric units</Label>
      </div>
    </Sample>
  ),
  Tabs: TabsFixture,
  Textarea: () => (
    <Sample>
      <Label htmlFor="sample-note">Trip notes</Label>
      <Textarea id="sample-note" placeholder="Add a note about this drive" />
    </Sample>
  ),
  TrendChip: () => (
    <Sample>
      <div className="flex flex-wrap gap-2">
        <TrendChip direction="down" label="0.352 seconds faster" meaning="good" text="0.352 s" />
        <TrendChip direction="up" label="16 percent farther" text="16%" />
        <TrendChip direction="up" label="8 percent more fuel used" meaning="bad" text="8%" />
      </div>
    </Sample>
  ),
};
