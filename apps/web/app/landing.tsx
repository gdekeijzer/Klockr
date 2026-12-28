import Image from 'next/image';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Logo } from '../components/brand/Logo';
import { Icon, type IconName } from '../components/Icon';
import { StartDemo } from '../components/demo/StartDemo';
import { QuickTimerCard } from './new-quick-timer';
import styles from './landing.module.css';

/**
 * Public landing / product page (`/`). Same Next.js app as the product; it only describes what
 * KLOCKR does today and every link goes to a real route or an anchor on this page. The working
 * Quick Timer form is part of the page, so "start in seconds" stays literally true.
 *
 * Product images in /public/product are real renders of the app (apps/web/visual).
 */
export function Landing() {
  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <Link href="/" className={styles.brand} aria-label="KLOCKR home">
          <Logo height={24} />
        </Link>
        <nav className={styles.nav} aria-label="Product">
          <a href="#operator">Operator</a>
          <a href="#boards">Boards</a>
          <a href="#scale">Events</a>
        </nav>
        <div className={styles.headerActions}>
          <Link href="/account" className={styles.navLink} data-testid="your-shows">
            Your Shows
          </Link>
          <Link href="/login" className={`${styles.cta} ${styles.ctaGhost}`}>
            Sign in
          </Link>
          <a href="#start" className={`${styles.cta} ${styles.ctaPrimary}`}>
            Start a timer
          </a>
        </div>
      </header>

      <main>
        <section className={styles.hero} aria-labelledby="hero-title">
          <div className={styles.heroText}>
            <p className={styles.eyebrow}>Stage timing &amp; show control</p>
            <h1 id="hero-title" className={styles.heroTitle}>
              Run your show.
              <br />
              Keep everyone <span className={styles.accent}>on time.</span>
            </h1>
            <p className={styles.heroLead}>
              Professional stage timing and show control for live productions — from a single timer
              to multi-room events.
            </p>
            <div className={styles.heroActions}>
              <a href="#start" className={`${styles.cta} ${styles.ctaPrimary} ${styles.ctaLarge}`}>
                <Icon name="play" size={16} />
                Start a timer
              </a>
              <a href="#operator" className={`${styles.cta} ${styles.ctaGhost} ${styles.ctaLarge}`}>
                Explore KLOCKR
              </a>
            </div>
            <StartDemo />
            <ul className={styles.proof}>
              <li>
                <Icon name="check" size={16} />
                No account needed
              </li>
              <li>
                <Icon name="check" size={16} />
                Running in seconds
              </li>
              <li>
                <Icon name="check" size={16} />
                From one timer to full events
              </li>
            </ul>
          </div>
          <div className={styles.heroVisual} aria-hidden>
            <div className={styles.glow} />
            <figure className={`${styles.screen} ${styles.screenMain}`}>
              <Image
                src="/product/operator-running.jpg"
                alt=""
                width={1440}
                height={900}
                priority
                unoptimized
              />
            </figure>
            <figure className={`${styles.screen} ${styles.screenBoard}`}>
              <Image src="/product/board-normal.jpg" alt="" width={1600} height={900} unoptimized />
            </figure>
          </div>
        </section>

        <section id="start" className={styles.start} aria-labelledby="start-title">
          <div className={styles.stepText}>
            <span className={styles.step}>01 · Start simple</span>
            <h2 id="start-title" className={styles.h2}>
              A useful timer before the coffee is poured.
            </h2>
            <p>
              Pick a duration and you are on the Operator view: start, pause, adjust and share a
              read-only Speaker Board link with the stage. Anonymous timers stay in this browser for
              7 days — sign in with a magic link to keep them.
            </p>
            <p className={styles.small}>
              Running several rooms or stages?{' '}
              <Link href="/event/new" data-testid="plan-event">
                Plan an Event
              </Link>
              {' · '}
              <Link href="/device">Set up a display Device</Link>
            </p>
          </div>
          <QuickTimerCard />
        </section>

        <Story
          id="operator"
          step="02 · Run the show"
          title="One calm control surface for the live moment."
          image="/product/operator-warning.jpg"
          imageAlt="KLOCKR Operator view in the warning phase, with the next item and the rundown"
          points={[
            ['play', 'Current timer and item dominate; Next is always one glance away.'],
            ['stop', 'STOP only stops the timer. END + NEXT finishes the item and moves on.'],
            ['clock', 'Adjust live in ±10 / ±30 seconds without touching the plan.'],
            ['layers', 'Parallel Queues for program, audio or video — each with its own Current.'],
          ]}
        />

        <section id="boards" className={styles.boards} aria-labelledby="boards-title">
          <div className={styles.stepText}>
            <span className={styles.step}>03 · Keep everyone informed</span>
            <h2 id="boards-title" className={styles.h2}>
              Boards the stage can read from the back of the room.
            </h2>
            <p>
              Speaker confidence, stage manager, FOH and agenda Boards follow the show in real time.
              White digits by default; amber and red only when time actually runs short.
            </p>
          </div>
          <div className={styles.boardStates}>
            {(
              [
                ['board-normal', 'On time'],
                ['board-warning', 'Warning'],
                ['board-overtime', 'Overtime'],
              ] as const
            ).map(([file, label]) => (
              <figure key={file} className={styles.boardState}>
                <Image
                  src={`/product/${file}.jpg`}
                  alt={`Speaker Board — ${label}`}
                  width={1600}
                  height={900}
                  unoptimized
                />
                <figcaption>{label}</figcaption>
              </figure>
            ))}
          </div>
          <ul className={styles.points}>
            <Point icon="link">Read-only share links — a Board never implies control.</Point>
            <Point icon="message">
              Send WRAP UP, 5 MIN or your own message to chosen audiences.
            </Point>
            <Point icon="offline">
              A brief network drop never turns a running Board into a spinner.
            </Point>
            <Point icon="monitor">Low-light mode for dark stages.</Point>
          </ul>
        </section>

        <Story
          id="scale"
          step="04 · Scale up"
          title="From one stage to a multi-room event."
          image="/product/event-dashboard.jpg"
          imageAlt="KLOCKR Event dashboard with live status per room"
          secondImage="/product/master-timeline.jpg"
          secondAlt="KLOCKR Master view with parallel Queue lanes on a timeline"
          points={[
            ['calendar', 'Plan with Strict or Sliding timing, fixed anchors and live projections.'],
            ['door', 'Events and Rooms with a live dashboard across every stage.'],
            ['monitor', 'Pair fixed screens once as Devices and assign them a Board.'],
            ['users', 'Invite your crew with roles, temporary role links and an HTTP API.'],
          ]}
          reverse
        />

        <section className={styles.closing} aria-labelledby="closing-title">
          <h2 id="closing-title" className={styles.h2}>
            Ready when the house lights go down.
          </h2>
          <div className={styles.heroActions}>
            <a href="#start" className={`${styles.cta} ${styles.ctaPrimary} ${styles.ctaLarge}`}>
              <Icon name="play" size={16} />
              Start a timer
            </a>
            <Link
              href="/event/new"
              className={`${styles.cta} ${styles.ctaGhost} ${styles.ctaLarge}`}
            >
              Plan an Event
            </Link>
          </div>
        </section>
      </main>

      <footer className={styles.footer}>
        <Logo height={18} />
        <nav aria-label="Footer">
          <Link href="/event/new">Plan an Event</Link>
          <Link href="/device">Set up a display Device</Link>
          <Link href="/account">Your Shows</Link>
          <Link href="/login">Sign in</Link>
        </nav>
      </footer>
    </div>
  );
}

function Point({ icon, children }: { icon: IconName; children: ReactNode }) {
  return (
    <li>
      <span className={styles.pointIcon}>
        <Icon name={icon} size={18} />
      </span>
      <span>{children}</span>
    </li>
  );
}

function Story(props: {
  id: string;
  step: string;
  title: string;
  image: string;
  imageAlt: string;
  secondImage?: string;
  secondAlt?: string;
  points: readonly (readonly [IconName, string])[];
  reverse?: boolean;
}) {
  return (
    <section
      id={props.id}
      className={styles.story}
      data-reverse={props.reverse === true}
      aria-labelledby={`${props.id}-title`}
    >
      <div className={styles.stepText}>
        <span className={styles.step}>{props.step}</span>
        <h2 id={`${props.id}-title`} className={styles.h2}>
          {props.title}
        </h2>
        <ul className={styles.points}>
          {props.points.map(([icon, text]) => (
            <Point key={text} icon={icon}>
              {text}
            </Point>
          ))}
        </ul>
      </div>
      <div className={styles.storyVisual}>
        <figure className={styles.screen}>
          <Image src={props.image} alt={props.imageAlt} width={1440} height={900} unoptimized />
        </figure>
        {props.secondImage && (
          <figure className={`${styles.screen} ${styles.screenSecond}`}>
            <Image
              src={props.secondImage}
              alt={props.secondAlt ?? ''}
              width={1440}
              height={900}
              unoptimized
            />
          </figure>
        )}
      </div>
    </section>
  );
}
