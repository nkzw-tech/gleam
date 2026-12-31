import { Button, Holo, SegmentedControl } from '@nkzw/design';
import { MarkdownEditor, type MarkdownEditorHandle } from '@nkzw/design-editor';
import { LineChart } from '@nkzw/design/charts';
import { CodeBlock } from '@nkzw/design/code-block';
import { MockupWorkspace } from '@nkzw/design/mockups';
import { Footer } from '@nkzw/design/site';
import { FileStrip, groupFileTabs } from '@nkzw/idee-editor';
import { prependText } from '@nkzw/idee-editor/capture';
import { ArrowRightIcon } from '@phosphor-icons/react/ArrowRight';
import { ArrowUpIcon } from '@phosphor-icons/react/ArrowUp';
import { ChatsCircleIcon } from '@phosphor-icons/react/ChatsCircle';
import { DeviceMobileIcon } from '@phosphor-icons/react/DeviceMobile';
import { PlayIcon } from '@phosphor-icons/react/Play';
import { SidebarSimpleIcon } from '@phosphor-icons/react/SidebarSimple';
import { XIcon } from '@phosphor-icons/react/X';
import '../../notes/notes.css';
import {
  useImperativeHandle,
  type Ref,
  Fragment,
  useMemo,
  useEffect,
  useLayoutEffect,
  useState,
  useRef,
} from 'react';
import { prepareGlide } from '../../notes/glide.js';
import { useFolderCompletion } from '../../src/FolderCompletion.js';
import { PromptEditor } from '../../src/PromptEditor.js';
import { Icon } from '../../src/UI.js';
import { Architecture } from './Architecture.js';
import { ForecastChanges, ForecastReview } from './ForecastReview.js';
import '@nkzw/design/apollo.css';
import '@nkzw/design/nakazawa.css';
import './site.css';
import '../../src/wordmark.css';
import './tour.css';
import { Compare, Hosting, Preview } from './RichReplies.js';
import { useMotion } from './useMotion.js';

const days = ['Fri', 'Sat', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu'];
const snow = [39.9, 26.7, 20.2, 19.5, 24.8, 16.5, 12.7],
  wind = [82, 6, 22, 37, 49, 56, 31];
function Choice({
  label,
  onChange,
  value,
  values,
}: {
  label: string;
  onChange: (v: string) => void;
  value: string;
  values: Array<string>;
}) {
  return (
    <SegmentedControl
      label={label}
      onChange={onChange}
      options={values.map((v) => ({ label: v, value: v }))}
      value={value}
    />
  );
}
function Summit() {
  return (
    <div className="gsSummit">
      <small>Hakuba · 1,831 m</small>
      <strong>Happo-one</strong>
    </div>
  );
}
function Bars({
  day,
  metric,
  select,
}: {
  day: number;
  metric: string;
  select: (i: number) => void;
}) {
  const snowy = metric === 'Snowfall',
    values = snowy ? snow : wind,
    unit = snowy ? 'cm' : 'km/h';
  return (
    <div className="gsGraph">
      <strong>
        {days[day]} · {values[day]} {unit}
      </strong>
      <div className="gsBars">
        {days.map((d, i) => (
          <button
            aria-label={d + ' ' + values[i] + ' ' + unit}
            aria-pressed={day === i}
            key={d}
            onClick={() => select(i)}
            type="button"
          >
            <span style={{ height: (values[i] / Math.max(...values)) * 78 + '%' }} />
            {d}
          </button>
        ))}
      </div>
    </div>
  );
}
const review = {
  decisions: [
    {
      id: 'forecast',
      options: [
        { id: 'Snowfall', label: 'Snowfall' },
        { id: 'Wind', label: 'Wind' },
      ],
      revision: 'ski',
      task: 'What should I see first?',
      title: 'Forecast',
    },
  ],
  id: 'gleam-hakuba',
  title: 'Snowboard Trip',
};
function Forecast({ revised, variant }: { revised: boolean; variant: string }) {
  const [day, select] = useState(1);
  if (revised) {
    const metrics = [
      { label: 'Snowfall', unit: 'cm', values: snow },
      { label: 'Wind', unit: 'km/h', values: wind },
    ];
    if (variant === 'Wind') {
      metrics.reverse();
    }
    return (
      <div className="forecastCompare">
        <strong>Happo-one · {days[day]}</strong>
        <div className="forecastTrends">
          {metrics.map(({ label, unit, values }) => {
            const y = (value: number) => 48 - (44 * value) / Math.max(...values);
            return (
              <div key={label}>
                <span>{label}</span>
                <div>
                  <b>{values[day]}</b> {unit}
                </div>
                <svg aria-hidden="true" viewBox="-5 -2 190 57">
                  <polyline
                    fill="none"
                    points={values.map((v, i) => i * 30 + ',' + y(v)).join(' ')}
                    stroke="currentColor"
                    strokeLinejoin="round"
                    strokeWidth="3"
                  />
                  <circle
                    cx={day * 30}
                    cy={y(values[day])}
                    fill="white"
                    r="4"
                    stroke="currentColor"
                    strokeWidth="3"
                  />
                </svg>
              </div>
            );
          })}
        </div>
        <div className="forecastWeek">
          {days.map((label, i) => (
            <button aria-pressed={i === day} key={label} onClick={() => select(i)} type="button">
              {label}
            </button>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="gsForecast">
      {variant === 'Wind' ? (
        <div className="gsWind">
          <span>Happo-one · {days[day]}</span>
          <strong>{wind[day]} km/h</strong>
          <span>Summit wind · {snow[day]} cm of new snow</span>
        </div>
      ) : (
        <Summit />
      )}
      <Bars day={day} metric={variant} select={select} />
    </div>
  );
}
function useInView<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        setVisible(entry.intersectionRatio >= 0.35);
      },
      { threshold: 0.35 },
    );
    if (ref.current) {
      observer.observe(ref.current);
    }
    return () => observer.disconnect();
  }, []);
  return [ref, visible] as const;
}
const morningTemperatures = [-12, -11, -10, -9, -12, -8, -7];
const hours = [
  ['8 am', 'snow', 0],
  ['9 am', 'snow', 0],
  ['10 am', 'snow', 1],
  ['11 am', 'cloud', 2],
  ['Noon', 'partly', 3],
  ['1 pm', 'sun', 3],
  ['2 pm', 'sun', 2],
  ['3 pm', 'partly', 2],
  ['4 pm', 'partly', 1],
  ['5 pm', 'cloud', 0],
  ['6 pm', 'snow', -1],
  ['7 pm', 'snow', -1],
] as const;
const conditions = { cloud: 'Cloudy', partly: 'Partly cloudy', snow: 'Snow showers', sun: 'Sunny' };
function HourlyForecast({ autoplay, day }: { autoplay: boolean; day: number }) {
  const rail = useRef<HTMLDivElement>(null);
  const drag = useRef<number | null>(null);
  useEffect(() => {
    if (!autoplay) {
      return;
    }
    const timer = setTimeout(() => rail.current?.scrollTo({ behavior: 'smooth', left: 176 }), 800);
    return () => clearTimeout(timer);
  }, [autoplay]);
  return (
    <section aria-label="Hourly forecast" className="gsWeather">
      <strong>
        Snow easing by noon <span>{days[day]}</span>
      </strong>
      <div
        aria-label="Hourly temperatures"
        className="gsHours"
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            e.currentTarget.scrollLeft +=
              (e.key === 'ArrowLeft' ? -1 : 1) *
              (e.currentTarget.firstElementChild?.clientWidth ?? 44);
          }
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
        onPointerDown={(e) => {
          if (e.pointerType === 'mouse' && e.button === 0) {
            drag.current = e.clientX + e.currentTarget.scrollLeft;
            e.currentTarget.setPointerCapture(e.pointerId);
          }
        }}
        onPointerMove={(e) => {
          if (drag.current != null) {
            e.currentTarget.scrollLeft = drag.current - e.clientX;
          }
        }}
        ref={rail}
        role="group"
        tabIndex={0}
      >
        {hours.map(([hour, icon, offset]) => (
          <span key={hour}>
            {hour}
            <img
              alt={conditions[icon]}
              draggable={false}
              height="23"
              src={'/weather/' + icon + '.svg'}
              width="23"
            />
            <b>{String(morningTemperatures[day] + offset).replace('-', '−')}°</b>
          </span>
        ))}
      </div>
    </section>
  );
}
function Phone({ metric }: { metric: string }) {
  const [visible, setVisible] = useState(false);

  const [weather, setWeather] = useState(false);
  const [phone, inView] = useInView<HTMLDivElement>();
  const motion = useMotion();
  const [manual, takeOver] = useState(false);
  const [hover, pause] = useState(false);
  const [step, advance] = useState(0);
  useEffect(() => {
    if (!motion || !inView || manual || hover || step === 3) {
      return;
    }
    const timer = setTimeout(() => {
      if (step === 0) {
        setVisible(true);
      } else if (step === 2) {
        setVisible(false);
        setWeather(true);
      }
      advance(step + 1);
    }, [950, 1700, 1100][step]);
    return () => clearTimeout(timer);
  }, [motion, inView, manual, hover, step]);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const close = useRef<HTMLButtonElement>(null);
  function open(button: HTMLButtonElement) {
    takeOver(true);
    trigger.current = button;
    requestAnimationFrame(() => close.current?.focus({ preventScroll: true }));
    setVisible(true);
  }
  function dismiss() {
    setVisible(false);
    trigger.current?.focus({ preventScroll: true });
  }
  const [day, select] = useState(1);
  return (
    <div
      className="gsPhone"
      data-nkzw="light"
      onFocusCapture={() => takeOver(true)}
      onPointerDownCapture={() => takeOver(true)}
      onPointerEnter={() => pause(true)}
      onPointerLeave={() => pause(false)}
      ref={phone}
    >
      <Summit />
      <div className="gsIsland" />
      <button
        aria-label="Chat with app"
        className="gsTalk"
        onClick={(event) => open(event.currentTarget)}
        type="button"
      >
        <ChatsCircleIcon size={21} />
      </button>
      <Bars day={day} metric={metric} select={select} />
      {weather ? (
        <HourlyForecast autoplay={motion && inView && !manual && !hover} day={day} />
      ) : (
        <p>
          {metric === 'Wind' ? (
            <>
              New snow <b>{snow[day]} cm</b>
            </>
          ) : (
            <>
              Summit wind <b>{wind[day]} km/h</b>
            </>
          )}
        </p>
      )}
      <button className="gsRequest" onClick={(event) => open(event.currentTarget)} type="button">
        Chat with app
      </button>
      {visible && (
        <section
          aria-label="Chat with Happo-one"
          className="gsSheet"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              dismiss();
            }
          }}
        >
          <div className="gsTools">
            <b>Happo-one</b>
            <Button aria-label="Close" onClick={() => dismiss()} ref={close} variant="quiet">
              <XIcon />
            </Button>
          </div>
          <img alt="" src="/mountain.png" width="48" />
          <h3>
            {step === 2 && !manual && !hover
              ? 'Updating your app…'
              : 'What would you like to change?'}
          </h3>
          <Button
            onClick={() => {
              setWeather(!weather);
              dismiss();
            }}
          >
            {weather ? 'Remove the weather forecast' : 'also add a weather forecast'}{' '}
            <ArrowUpIcon />
          </Button>
        </section>
      )}
    </div>
  );
}
const threads = {
  architecture: ['How it works', 'Where does my data go?'],
  changes: ['Offline forecast', 'Let me check the forecast offline.'],
  compare: ['Compare designs', 'Can I compare the forecast headers?'],
  demo: ['Forecast designs', 'Show me two layouts for my ski forecast.'],
  guide: ['Workspace guide', 'How do I work with Codex or Claude Code in Gleam?'],
  ideas: ['Trip ideas', 'How do I save an idea without sending it?'],
  iphone: ['Pair an iPhone', 'How do I pair my iPhone?'],
  launch: ['Launch video', 'Can you show me Gleam in a minute?'],
  phone: ['iOS apps', 'Can I keep using Codex and just add Gleam on my iPhone?'],
  preview: ['Preview the app', 'Can I restart the forecast preview?'],
  report: ['When to ski', 'Which day should I go skiing?'],
  review: ['Review in chat', 'How do I review what changed?'],
  runner: ['Cloud runner', 'Can Codex or Claude Code work with my Mac closed?'],
  setup: ['Set up Gleam', 'How do I get started?'],
  welcome: ['Welcome to Gleam', 'What can I build with Gleam?'],
} as const;
type Thread = keyof typeof threads;
const navigation = [
  ['launch', 'Video'],
  ['review', 'Workspace'],
  ['guide', 'Guide'],
  ['phone', 'iPhone'],
  ['architecture', 'Architecture'],
] satisfies Array<[Thread, string]>;
async function exampleFolders(prefix: string) {
  return [
    '~/Projects/',
    '~/Downloads/',
    '~/Documents/',
    '~/Projects/Hakuba/',
    '~/Projects/Gleam/',
  ].filter((path) => path !== prefix && path.toLowerCase().startsWith(prefix.toLowerCase()));
}
const projects = [
  {
    chats: ['welcome', 'launch', 'review', 'guide'],
    icon: <img alt="" src="/gleam.svg" />,
    name: 'Gleam',
  },
  {
    chats: ['ideas', 'demo', 'report', 'preview', 'compare', 'changes'],
    icon: <img alt="" src="/mountain.png" />,
    name: 'Snowboard Trip',
  },
  {
    chats: ['phone', 'architecture', 'runner', 'setup', 'iphone'],
    icon: <DeviceMobileIcon size={23} weight="duotone" />,
    name: 'Platform',
  },
] as const;
const order: Array<Thread> = projects.flatMap(({ chats }) => [...chats]);
const prompts: Array<[Thread, RegExp]> = [
  ['runner', /hosted|cloudflare|cloud runner|mac closed/i],
  ['ideas', /draft|idea|pinned/i],
  ['preview', /preview|server|port 4617/i],
  ['compare', /compare|image|screenshot/i],
  ['launch', /film|video|launch/i],
  ['architecture', /privacy|platform|data|host|fate|void|architecture/i],
  ['guide', /guide|workspace|notes/i],
  ['iphone', /pair|set up.*iphone/i],
  ['setup', /set ?up|install|start/i],
  ['iphone', /claude.*(?:phone|ios|mobile)|(?:phone|ios|mobile).*claude/i],
  ['phone', /phone|ios|mobile|store/i],
  ['guide', /claude|codex/i],
  ['demo', /design|mock|layout/i],
  ['changes', /offline|code|changes|diff/i],
  ['review', /review/i],
  ['report', /ski|weather|snow|wind|day|report|forecast/i],
  ['welcome', /gleam|welcome/i],
];
const initialNotes = {
  'Ideas.md':
    '# Forecast ideas\n\nShow the **snowfall overnight** before the weekly outlook.\n\n- Add first lift times\n- Compare nearby resorts\n- Flag high winds',
  'Trip.md':
    '# First tracks\n\nSaturday at **Happo-one**\n\nMeet at the gondola at 8:00.\n\n## Before we go\n\n- Check summit wind\n- Pick a forecast\n- Save it offline',
};
const filenames = Object.keys(initialNotes);
type Capture = (text: string, prompt: HTMLElement) => boolean;
function Notes({ capture, close }: { capture: Ref<Capture>; close: () => void }) {
  const [notes, write] = useState<Record<string, string>>(initialNotes);
  const [active, open] = useState(filenames[0]);
  const [tabs, reorder] = useState(filenames);
  const [pins, pin] = useState<Array<string>>([filenames[0]]);
  useImperativeHandle(capture, () => (text, prompt) => {
    const id = pins.includes(active) ? active : pins[0];
    if (!id) {
      return false;
    }
    const content = prependText(notes[id], text);
    prepareGlide(prompt, { content, id, version: '' }, 'prepend');
    open(id);
    write({ ...notes, [id]: content });
    return true;
  });
  return (
    <>
      <header className="padHead">
        <FileStrip
          formatLabel={(path) => path.replace(/\.md$/, '')}
          nav={{
            ...groupFileTabs(tabs, pins),
            active,
            close(path) {
              const remaining = tabs.filter((t) => t !== path);
              if (!remaining.length) {
                close();
                reorder(filenames);
                return;
              }
              reorder(remaining);
              if (path === active) {
                open(remaining[0]);
              }
            },
            open,
            reorder,
            togglePin(path) {
              pin(pins.includes(path) ? pins.filter((p) => p !== path) : [...pins, path]);
            },
          }}
        />
      </header>
      <div className="notePaper" data-path={active}>
        <div className="writing">
          <MarkdownEditor
            aria-label="Trip notes"
            emoji={false}
            key={active}
            onChange={(value) => write({ ...notes, [active]: value })}
            toolbar={false}
            value={notes[active]}
            variant="plain"
          />
        </div>
      </div>
    </>
  );
}
function Film({ launch }: { launch: boolean }) {
  const motion = useMotion();
  const file = launch ? 'launch' : 'details';
  return (
    <video
      aria-label={launch ? 'Gleam launch' : 'Gleam details'}
      autoPlay={motion}
      controls
      muted
      playsInline
      poster={'/' + file + '.jpg'}
      src={'/' + file + '.mp4'}
    />
  );
}
type Go = (id: Thread) => void;
type Feedback = { choice?: string; note: string; revise?: boolean };
function ForecastReviewStep({
  revision,
  update,
}: {
  revision: number;
  update?: (feedback: Feedback) => void;
}) {
  const current = useMemo(
    () => ({
      ...review,
      decisions: review.decisions.map((decision) => ({ ...decision, revision: 'ski-' + revision })),
      id: review.id + '-' + revision,
    }),
    [revision],
  );
  return (
    <div className="gsArtifact forecastReview" inert={!update}>
      <MockupWorkspace
        embedded
        key={revision}
        onReviewChange={({ forecast }) => {
          const { choice, comments, note, revise } = forecast;
          update?.({
            choice,
            note: [note, ...(comments ?? []).map(({ text }) => text)].filter(Boolean).join('\n'),
            revise,
          });
        }}
        render={({ variant }) => <Forecast revised={revision % 2 === 1} variant={variant} />}
        review={current}
      />
    </div>
  );
}
function Reply({ go, id, metric }: { go: Go; id: Exclude<Thread, 'changes'>; metric?: string }) {
  const [chart, change] = useState(metric ?? 'Snowfall');
  switch (id) {
    case 'preview':
      return (
        <Preview>
          <Forecast revised={false} variant={metric ?? 'Snowfall'} />
        </Preview>
      );
    case 'compare':
      return <Compare />;
    case 'runner':
      return <Hosting />;
    case 'ideas':
      return null;
    case 'welcome':
      return (
        <>
          <h2>Think, Explore, Review.</h2>
          <p>
            Work with Codex or Claude Code on your Mac. Compare designs, explore reports and review
            code in the chat. Pick up the conversation on your iPhone.
          </p>
          <div className="cover">
            <img alt="" src="/launch.jpg" />
            <Button icon={<PlayIcon weight="fill" />} onClick={() => go('launch')}>
              Watch the launch video <small>1:04</small>
            </Button>
          </div>
          <p>
            You can also keep your current Codex setup and{' '}
            <button className="textbtn" onClick={() => go('phone')} type="button">
              use Gleam just on iPhone →
            </button>
          </p>
        </>
      );
    case 'launch':
      return (
        <>
          <p className="ready">The launch video is ready.</p>
          <Film launch />
        </>
      );
    case 'phone':
      return (
        <div className="iosSplit">
          <div>
            <h2>Install and edit apps on your iPhone</h2>
            <p>
              Yes. Keep using Codex on your Mac. Pair the Gleam iOS app with your host and run the
              relay on your Mac. The Gleam desktop app is optional.
            </p>
            <p>
              Ask Codex to install an app on your phone. Tap <b>Chat with app</b> to change it as
              you use it.
            </p>
            <p>
              <a href="#runner">Work with your Mac closed →</a>
            </p>
            <a className="nkzw-button" href="#iphone">
              Set up my iPhone
            </a>
          </div>
          <div className="phoneStage">
            <Phone metric={metric ?? 'Snowfall'} />
          </div>
        </div>
      );
    case 'architecture':
      return <Architecture />;
    case 'review':
      return (
        <>
          <p>
            Open a mockup, explore a report or jump straight to a changed file in Codiff. Your notes
            stay beside the chat.
          </p>
          <Film launch={false} />
          <div className="inlineNav">
            <Button onClick={() => go('demo')}>Mockup</Button>
            <Button onClick={() => go('report')}>Report</Button>
            <Button onClick={() => go('preview')}>Preview</Button>
            <Button onClick={() => go('compare')}>Screenshots</Button>
            <Button onClick={() => go('changes')}>Changes</Button>
          </div>
        </>
      );
    case 'guide':
      return (
        <article className="instructions">
          <h2>Work with Codex or Claude Code</h2>
          <p>
            With both agents enabled, Gleam asks which one to use for each new chat. Set a default
            in <b>Settings → Agents</b> or right-click a project’s new chat icon to choose once.
          </p>
          <h3>
            <a href="#ideas">Keep a plan beside your chat →</a>
          </h3>
          <p>
            Open a Markdown file from Notes and right-click its tab to pin it to the thread. Gleam
            shares the path with your agent even when you hide Notes. Ask explicitly if you want it
            to edit the file.
          </p>
          <h3>
            <a href="#demo">Review a design →</a>
          </h3>
          <p>
            With the Apollo skills installed, ask for “$mockup two layouts for a ski forecast with
            snow and wind.” Pick a design, add comments and use Apply choices to send your feedback.
          </p>
          <h3>
            <a href="#report">Explore the evidence →</a>
          </h3>
          <p>
            Ask for “$report which day is best for skiing based on this forecast.” Change the metric
            or select a day to explore what affects the recommendation.
          </p>
          <h3>
            <a href="#changes">Inspect the changes →</a>
          </h3>
          <p>
            Select a changed file in the reply to open it in Codiff. Switch threads while you review
            and return to the same diff.
          </p>

          <p>
            Type <code>~/P</code> in the prompt and press <kbd>Tab</kbd> to complete a folder path.
          </p>
          <a href="#iphone">Set up your iPhone →</a>
        </article>
      );
    case 'setup':
      return (
        <article className="instructions">
          <h2>Install Gleam on your Mac</h2>
          <p>
            On an Apple silicon Mac, install Gleam with <a href="https://brew.sh/">Homebrew</a>.
          </p>
          <CodeBlock code="brew install --cask nkzw-tech/tap/gleam" language="bash" />
          <p>
            Without Homebrew, download the Mac zip from{' '}
            <a href="https://github.com/nkzw-tech/gleam/releases">GitHub Releases</a>, unzip it and
            drag Gleam to Applications.
          </p>
          <p>
            Gleam uses the agents you already have on your Mac. Sign in to either one in Terminal,
            then open Gleam.
          </p>
          <ul>
            <li>
              <a href="https://developers.openai.com/codex/cli/">Codex</a> —{' '}
              <code>codex login</code>
            </li>
            <li>
              <a href="https://code.claude.com/docs/en/overview">Claude Code</a> —{' '}
              <code>claude auth login</code>
            </li>
          </ul>
          <p>
            Your Codex chats appear automatically. To include existing Claude Code chats, turn on{' '}
            <b>Show Claude Code chats started outside Gleam</b> in <b>Settings → Agents</b>.
          </p>
          <a href="#guide">Explore the workspace →</a>
          <h3>Set up iPhone, hosting or Codex skills</h3>
          <p>With Node.js 26.12 or newer on your Mac, run</p>
          <CodeBlock code={'npm install -g @nkzw/gleam@beta\ngleam setup'} language="bash" />
          <p>
            Press Space to select what you need, then press Enter. If you already installed Gleam,
            skip <strong>Mac app</strong>.
          </p>
          <h3>Host your apps on another machine</h3>
          <p>
            Select <strong>Hosting and relay</strong> during setup or run <code>gleam setup</code>
            again on your Mac. Choose <strong>Existing Void platform</strong>.
          </p>
          <p>
            Enter your Void platform URL, choose a dedicated project and confirm the Gleam app URL.
            Setup deploys your catalog to that project. Your agents and the relay stay on your Mac.
          </p>
          <p>
            You can also{' '}
            <a href="https://github.com/nkzw-tech/gleam/blob/main/mobile/README.md#self-host-on-linux">
              host the catalog on Linux
            </a>{' '}
            without Void and use <a href="https://myflare.dev/">Myflare</a> for app APIs. Keep the
            relay on your Mac and connect it over SSH.
          </p>
          <h3>Connect your iPhone</h3>
          <a href="#iphone">Pair your iPhone →</a>
        </article>
      );
    case 'iphone':
      return (
        <article className="instructions">
          <h2>Pair an iPhone</h2>
          <p>
            Connect your unlocked iPhone or iPad to your Mac. Sign in to Xcode with your Apple
            Account, install the iOS 26 SDK and enable Developer Mode on your phone.
          </p>
          <p>
            With the{' '}
            <a href="https://github.com/nkzw-tech/gleam/blob/main/mobile/README.md">Gleam CLI</a>{' '}
            installed on your Mac, run
          </p>
          <CodeBlock code={'gleam setup --ios --host'} language="bash" />
          <p>
            If you already configured a host, run <code>gleam setup --ios</code> instead.
          </p>
          <p>
            Choose an existing Void project or keep the catalog on your Mac behind a private HTTPS
            gateway. Keep the Mac awake and the relay running for new requests.
          </p>
          <p>
            With the Mac relay, new chats on iPhone use Codex. For Claude Code, start a chat in
            Gleam on your Mac, then open the same chat on your phone.
          </p>
          <h3>Hosting on Linux</h3>
          <p>
            You can run the private catalog on Linux and use{' '}
            <a href="https://myflare.dev/">Myflare</a> for app APIs. Follow the{' '}
            <a href="https://github.com/nkzw-tech/gleam/blob/main/mobile/README.md#self-host-on-linux">
              manual hosting instructions
            </a>
            . The setup command installs the relay on your Mac.
          </p>
          <h3>Pair another device</h3>
          <p>
            For another device, open Settings → Connections → Pair device on your Mac, scan the QR
            code and compare the codes. Each device has its own permissions. Only pair a device you
            trust. The relay can send messages and respond to approvals.
          </p>

          <a href="#guide">Read the workspace guide →</a>
        </article>
      );
    case 'demo':
      return null;
    case 'report':
      return (
        <div className="gsReport">
          <p className="gsVerdict">
            <strong>Ride on Saturday.</strong>Saturday brings 27 cm of fresh snow and light winds.
            Friday’s winds reach 82 km/h.
          </p>
          <Choice label="Forecast" onChange={change} value={chart} values={['Snowfall', 'Wind']} />
          <LineChart
            labels={days}
            series={[{ name: 'Happo-one', values: chart === 'Wind' ? wind : snow }]}
            title={chart === 'Wind' ? 'Summit wind' : 'Fresh snow'}
            unit={chart === 'Wind' ? ' km/h' : ' cm'}
          />
        </div>
      );
  }
}
export function Home({ initial = 'welcome' }: { initial?: Thread } = {}) {
  const [active, setActive] = useState<Thread>(initial);
  const [reviewPath, setReviewPath] = useState<string>();
  const reviewing = active === 'changes' && !!reviewPath;
  const [read, mark] = useState({ launch: false, phone: false });
  const [drawer, show] = useState(false);
  const next = order.at(order.indexOf(active) + 1);
  const [panels, setPanels] = useState<Partial<Record<Thread, boolean>>>({});
  const notes = panels[active] ?? false;
  function toggle(open: boolean) {
    setPanels((previous) => ({ ...previous, [active]: open }));
  }
  const [feedback, setFeedback] = useState<Feedback>({ note: '' });
  const [replies, setReplies] = useState<Array<Feedback & { prompt: string; revision: number }>>(
    [],
  );
  const metric = replies.findLast((reply) => reply.choice)?.choice;
  const lastRequest = replies.findLastIndex((reply) => !reply.choice);
  const motion = useMotion();
  const capture = useRef<Capture>(null);
  const editor = useRef<MarkdownEditorHandle>(null);
  const folders = useFolderCompletion(editor, exampleFolders);
  const [query, search] = useState('');
  const [expanded, expand] = useState(false);
  const [drafts, setDrafts] = useState<Partial<Record<Thread, string>>>({
    ideas: 'Check the last shuttle back to Hakuba.',
  });
  const draft = drafts[active] ?? '';
  function edit(value: string) {
    setDrafts((previous) => ({ ...previous, [active]: value }));
  }
  const [hint, setHint] = useState(false);
  const [messages, update] = useState<Partial<Record<Thread, string>>>({});
  const feed = useRef<HTMLDivElement>(null);
  const offsets = useRef<Partial<Record<Thread, number>>>({});
  useLayoutEffect(() => {
    feed.current!.scrollTop = offsets.current[active] ?? 0;
  }, [active]);
  useEffect(() => {
    if (initial !== 'welcome') {
      // Enter the home route so Void keeps the workspace mounted on Back.
      location.replace('/' + location.search + (location.hash || '#' + initial));
      return;
    }
    // Start a fresh sample on page load, but keep the choice across thread changes.
    try {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith('nkzw.mockups.' + review.id + '-')) {
          localStorage.removeItem(key);
        }
      }
    } catch {
      // Apollo still works in memory when storage is unavailable.
    }
    function sync() {
      const hash = location.hash.slice(1);
      const id = Object.hasOwn(threads, hash) ? (hash as Thread) : 'welcome';
      setActive(id);
      if (id === 'launch' || id === 'phone') {
        mark((previous) => ({ ...previous, [id]: true }));
      }
      expand(false);
      if ((id === 'demo' || id === 'ideas') && window.matchMedia('(min-width:1050px)').matches) {
        setPanels((previous) => ({ [id]: true, ...previous }));
      }
      show(false);
      setHint(false);
    }
    sync();
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, [initial]);
  function go(id: Thread) {
    show(false);
    search('');
    setHint(false);
    if (id !== active) {
      location.hash = id;
    }
  }
  const last = replies.at(-1);
  const pendingChoice =
    active === 'demo' &&
    (feedback.revise || feedback.note.trim() || feedback.choice) &&
    (feedback.choice !== last?.choice ||
      feedback.note !== last?.note ||
      feedback.revise !== last?.revise);
  const offer = pendingChoice && !draft.trim();
  const revealReply = useRef(false);
  useLayoutEffect(() => {
    if (revealReply.current && feed.current) {
      revealReply.current = false;
      const latest = feed.current.querySelectorAll('.mine').item(replies.length);
      feed.current.scrollTo({
        behavior: motion ? 'smooth' : 'instant',
        top: latest
          ? feed.current.scrollTop +
            latest.getBoundingClientRect().top -
            feed.current.getBoundingClientRect().top -
            24
          : feed.current.scrollHeight,
      });
    }
  }, [replies, motion]);
  const [needsPin, setNeedsPin] = useState(false);
  function saveIdea() {
    const prompt = document.querySelector<HTMLElement>(
      '.tour .samplePrompt [contenteditable=true]',
    );
    if (!draft.trim() || !prompt) {
      return;
    }
    const moved = capture.current?.(draft, prompt);
    setNeedsPin(!moved);
    toggle(true);
    if (moved) {
      edit('');
      setHint(false);
    }
  }
  useEffect(() => {
    function keys(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        expand(false);
        if (reviewing) {
          setReviewPath(undefined);
        }
        search('');
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'p') {
        event.preventDefault();
        expand(false);
        show(document.querySelector('.tour')!.clientWidth < 740);
        requestAnimationFrame(() =>
          document.querySelector<HTMLInputElement>('.threadQuery')?.focus(),
        );
      }
    }
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  }, [reviewing]);
  function send() {
    const text = draft.trim();
    if (pendingChoice) {
      revealReply.current = true;
      const prompt =
        text ||
        (feedback.choice
          ? 'Apply my mockup choices and address my comments.'
          : 'Show me another forecast layout.');
      setReplies([
        ...replies,
        { ...feedback, prompt, revision: (last?.revision ?? 0) + (feedback.choice ? 0 : 1) },
      ]);
      if (!feedback.choice) {
        setFeedback({ note: '' });
      }
      edit('');
      setHint(false);
      return;
    }
    if (!text) {
      return;
    }
    const match = prompts.find(([, pattern]) => pattern.test(text));
    if (!match) {
      setHint(true);
      return;
    }
    update({ ...messages, [match[0]]: text });
    edit('');
    go(match[0]);
  }
  const filter = query.trim().toLowerCase();
  const results = projects.flatMap((project) => {
    const chats = project.chats.filter((id) =>
      (project.name + ' ' + threads[id].join(' ')).toLowerCase().includes(filter),
    );
    return chats.length ? [{ ...project, chats }] : [];
  });
  function thread(id: Thread) {
    const unread = (id === 'launch' || id === 'phone') && !read[id];
    return (
      <button
        aria-pressed={id === active}
        className="thread"
        key={id}
        onClick={() => go(id)}
        type="button"
      >
        {threads[id][0]}
        {unread && <i aria-label="Unread" />}
        {id === 'demo' && !feedback.choice && (
          <i aria-label="Awaiting choice" className="pendingChoice" />
        )}
      </button>
    );
  }
  return (
    <div className="gs tour" data-nkzw="auto">
      <div className="gsSky" />
      <header>
        <h1>
          <a className="brand gleamWord" href="#welcome">
            <Holo>Gleam</Holo>
          </a>
        </h1>
        <nav aria-label="Explore Gleam">
          {navigation.map(([id, label]) => (
            <a aria-current={active === id ? 'location' : undefined} href={'#' + id} key={id}>
              {label}
            </a>
          ))}
        </nav>
        <a
          aria-current={active === 'setup' ? 'location' : undefined}
          className="nkzw-button"
          href="#setup"
        >
          Get started <ArrowRightIcon />
        </a>
      </header>
      <main className="desk" data-drawer={drawer} data-expanded={expanded}>
        <aside aria-label="Threads">
          <input
            aria-label="Search threads"
            className="threadQuery nkzw-input"
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && results.length) {
                go(results[0].chats[0]);
              }
            }}
            placeholder="Search threads"
            type="search"
            value={query}
          />
          {!results.length && <p>No matching threads</p>}
          {results.map(({ chats, icon, name }) => (
            <Fragment key={name}>
              <div className="folder">
                {icon}
                {name}
              </div>
              {chats.map(thread)}
            </Fragment>
          ))}
          <Footer
            brand={
              <a className="nkzw-nakazawa" href="https://nakazawa.tech">
                <Holo variant="opal">Nakazawa Tech</Holo>
              </a>
            }
            github="https://github.com/nkzw-tech/gleam"
          />
        </aside>
        <div className="threadRoot" data-note={notes}>
          <div className="room">
            <div className="conversation">
              <div className="bar" inert={reviewing}>
                <button
                  aria-expanded={drawer}
                  aria-label="Threads"
                  className="menu"
                  onClick={() => show(!drawer)}
                  type="button"
                >
                  <SidebarSimpleIcon size={19} />
                </button>
                <strong>{threads[active][0]}</strong>
                {['demo', 'report', 'compare'].includes(active) && (
                  <Button onClick={() => expand(!expanded)} size="small" variant="quiet">
                    {expanded ? 'Back to chat' : 'Expand'}
                  </Button>
                )}
                {!read.launch && !expanded && (
                  <button className="shortcut" onClick={() => go('launch')} type="button">
                    Launch video
                    <i />
                  </button>
                )}
              </div>
              <div
                className="feed"
                inert={reviewing}
                key={active}
                onScroll={(event) => {
                  offsets.current[active] = event.currentTarget.scrollTop;
                }}
                ref={feed}
              >
                <div className="turn">
                  <div className="mine">{messages[active] ?? threads[active][1]}</div>
                  {active === 'changes' ? (
                    <ForecastChanges select={setReviewPath} />
                  ) : (
                    <Reply go={go} id={active} metric={metric} />
                  )}
                  {active === 'ideas' && (
                    <>
                      <h2>Keep a thought for later</h2>
                      <p>
                        In Gleam for Mac, one shortcut moves your draft to the top of your pinned
                        note without sending it to your agent.
                      </p>
                      <div className="tryShortcut">
                        <button
                          aria-label="Try Command Option Right Arrow"
                          disabled={!draft.trim()}
                          onClick={saveIdea}
                          type="button"
                        >
                          <kbd>⌘</kbd>
                          <kbd>⌥</kbd>
                          <kbd>→</kbd>
                        </button>
                        <span role="status">
                          {needsPin
                            ? 'Pin a note first.'
                            : draft.trim()
                              ? 'Tap the keys to try it.'
                              : 'Type another draft to try again.'}
                        </span>
                      </div>
                    </>
                  )}
                  {active === 'demo' && (
                    <ForecastReviewStep
                      revision={0}
                      update={lastRequest === -1 ? setFeedback : undefined}
                    />
                  )}
                  {active === 'demo' &&
                    replies.map((applied, index) => (
                      <Fragment key={index}>
                        <div className="mine">
                          {applied.prompt}
                          {applied.note && <div>{applied.note}</div>}
                        </div>
                        {applied.choice ? (
                          <>
                            <p role="status">
                              The forecast now shows {applied.choice.toLowerCase()} first.
                            </p>
                            {index === replies.length - 1 && (
                              <button className="textbtn" onClick={() => go('phone')} type="button">
                                See {applied.choice.toLowerCase()} on iPhone →
                              </button>
                            )}
                          </>
                        ) : (
                          <>
                            <p>
                              {applied.revision % 2 === 1
                                ? 'Compare snowfall and wind side by side for each day.'
                                : 'Here’s a photo layout with a daily breakdown.'}
                            </p>
                            <ForecastReviewStep
                              revision={applied.revision}
                              update={index === lastRequest ? setFeedback : undefined}
                            />
                          </>
                        )}
                      </Fragment>
                    ))}
                </div>
              </div>
              {reviewing && (
                <ForecastReview back={() => setReviewPath(undefined)} path={reviewPath} />
              )}
            </div>
            <div className="compose">
              <div className="samplePrompt" ref={folders.host}>
                <PromptEditor
                  emoji={false}
                  onChange={(value) => {
                    edit(value);
                    setHint(false);
                  }}
                  onKeyDown={(e) => {
                    if (
                      active === 'ideas' &&
                      e.key === 'ArrowRight' &&
                      e.metaKey &&
                      e.altKey &&
                      !e.shiftKey &&
                      !e.nativeEvent.isComposing
                    ) {
                      e.preventDefault();
                      if (!e.repeat) {
                        saveIdea();
                      }
                      return;
                    }
                    if (folders.handle(e)) {
                      return;
                    }
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      send();
                    }
                  }}
                  ref={editor}
                  value={draft}
                />
                {folders.completion}
              </div>
              <div className="composeTools">
                {!offer && (
                  <>
                    {' '}
                    {hint ? (
                      <span role="status">Try “Show the video” or “Review changes”.</span>
                    ) : (
                      !draft &&
                      next &&
                      (active !== 'demo' || last?.choice) && (
                        <button className="follow" onClick={() => go(next)} type="button">
                          {threads[next][1]}
                        </button>
                      )
                    )}
                  </>
                )}
                <Button
                  aria-label={
                    offer ? (feedback.choice ? 'Apply choices' : 'Send feedback') : 'Send prompt'
                  }
                  className="send"
                  data-expanded={!!offer}
                  disabled={!offer && !draft.trim()}
                  onClick={send}
                >
                  <svg aria-hidden="true" viewBox="0 0 20 20">
                    <path
                      d="M4 10 L10 4 L16 10 M10 4 L10 16"
                      fill="none"
                      stroke="currentColor"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth="2.35"
                    />
                  </svg>
                  <span aria-hidden="true">
                    {feedback.choice ? 'Apply choices' : 'Send feedback'}
                  </span>
                </Button>
              </div>
            </div>
          </div>
          <section aria-label="Markdown notes" className="pad" hidden={!notes}>
            <Notes capture={capture} close={() => toggle(false)} />
          </section>
          <Icon
            className={'notesToggle' + (notes ? ' opened' : '')}
            icon={<SidebarSimpleIcon />}
            label={notes ? 'Hide notes' : 'Open notes'}
            onClick={() => toggle(!notes)}
          />
        </div>
        {drawer && (
          <button
            aria-label="Close threads"
            className="scrim"
            onClick={() => show(false)}
            type="button"
          />
        )}
      </main>
    </div>
  );
}
