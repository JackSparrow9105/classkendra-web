import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

/** marked = register saved · open = class has started, register not saved · later = starts later today · off = no class today */
export type RoomState = 'marked' | 'open' | 'later' | 'off';

export interface Room {
  id: string;
  name: string;
  state: RoomState;
}

type Sky = 'dawn' | 'day' | 'rain' | 'dusk' | 'night';

interface Paint {
  sky: string; sun: string; cloud: string; trees: string; trunk: string; grass: string;
  wall: string; tower: string; trim: string; door: string; gate: string;
}

const DAY: Paint = {
  sky: '#cfe8fb', sun: '#ffc845', cloud: '#ffffff', trees: '#7dbb8b', trunk: '#7a4a2a', grass: '#4f9b67',
  wall: '#ffdc9a', tower: '#ffe9bd', trim: '#b5472b', door: '#8a4a34', gate: '#5a2f22',
};
const PAINT: Record<Sky, Paint> = {
  day: DAY,
  dawn: { ...DAY, sky: '#ffdcc2', sun: '#ff9a5c', cloud: '#fff1e6', trees: '#88a98a' },
  dusk: { ...DAY, sky: '#ffcfae', sun: '#f9743d', cloud: '#ffe6d6', trees: '#7d9b7c', grass: '#4a8a5f', wall: '#f5cd8d' },
  rain: { ...DAY, sky: '#a9bfcf', cloud: '#e3eaef', trees: '#4f8a68', grass: '#3f8159', wall: '#f0cb88', tower: '#f7dcab' },
  night: {
    sky: '#2b2a63', sun: '#f4efd2', cloud: '#3d3c7c', trees: '#24483f', trunk: '#1b2b2b', grass: '#1f4a3a',
    wall: '#9a7f86', tower: '#ab8f94', trim: '#5e2b33', door: '#33203a', gate: '#ffd77a',
  },
};

const hourOf = (d: Date) => d.getHours() + d.getMinutes() / 60;
/** Different every day, the same all day. */
const dayNumber = (d: Date) => Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000);

/** The sky over the school. Rain comes about every second day from mid-June to September: by the calendar, not the real weather. */
export function skyAt(d: Date): Sky {
  const h = hourOf(d);
  if (h < 5.5 || h >= 18.75) return 'night';
  const m = d.getMonth() + 1;
  if ((m > 6 || (m === 6 && d.getDate() > 14)) && m < 10 && (dayNumber(d) * 7) % 11 < 5) return 'rain';
  if (h < 8) return 'dawn';
  return h < 17 ? 'day' : 'dusk';
}

const LEFT_X = 112;
const RIGHT_X = 454;
const SIDE_W = 194;

/**
 * The school at the top of the dashboard. Nothing here is decoration only: every class is a window that lights up when
 * its register is saved, the clock and the sun follow the time, and some monsoon afternoons are rainy.
 * Up to 6 classes use the top floor, 12 both floors, and bigger schools smaller windows (24 at most, see `windows`).
 */
@Component({
  selector: 'app-school-scene',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './school-scene.html',
  styleUrl: './school-scene.scss',
})
export class SchoolScene {
  readonly rooms = input.required<Room[]>();
  readonly now = input.required<Date>();
  /** Schools have a bus and are dark after hours; coaching centres often teach in the evening. */
  readonly school = input(true);
  /** Read out in place of the picture. */
  readonly label = input('');
  /** A window was clicked: the id of its class. */
  readonly open = output<string>();

  private readonly hour = computed(() => hourOf(this.now()));
  private readonly dayNo = computed(() => dayNumber(this.now()));
  protected readonly sky = computed(() => skyAt(this.now()));
  protected readonly paint = computed(() => PAINT[this.sky()]);

  /** The sun crosses the sky from 5:30 to 18:45; at night the moon takes the same path. */
  protected readonly sun = computed(() => {
    const h = this.hour();
    const night = this.sky() === 'night';
    const t = night ? ((h + 24 - 18.75) % 24) / 10.75 : (h - 5.5) / 13.25;
    return { x: Math.round(60 + 640 * t), y: Math.round(150 - 122 * Math.sin(Math.PI * t)) };
  });
  /** Clouds sit somewhere else each day and move slowly through it. */
  protected readonly clouds = computed(() => {
    const at = (seed: number, speed: number) => ((this.dayNo() * seed + this.hour() * speed) % 860) - 60;
    return [
      { x: Math.round(at(137, 14)), y: 40 },
      { x: Math.round(at(311, 9)), y: 18 },
    ];
  });

  protected readonly hands = computed(() => {
    const d = this.now();
    return {
      h: `rotate(${(d.getHours() % 12) * 30 + d.getMinutes() / 2} 380 112)`,
      m: `rotate(${d.getMinutes() * 6} 380 112)`,
    };
  });

  /** The bus stands outside before school and at going-home time, on days with classes. */
  protected readonly bus = computed(() => {
    const h = this.hour();
    return this.school() && this.rooms().some((r) => r.state !== 'off') && ((h >= 7 && h < 8.25) || (h >= 13.5 && h < 14.75));
  });

  private readonly lightsOut = computed(() => this.school() && (this.hour() >= 17.5 || this.hour() < 6));

  protected readonly grid = computed(() => {
    const n = this.rooms().length;
    if (n <= 6) return { cols: 3, rows: 1, h: 44, ys: [122] };
    if (n <= 12) return { cols: 3, rows: 2, h: 44, ys: [122, 198] };
    if (n <= 16) return { cols: 4, rows: 2, h: 44, ys: [122, 198] };
    return { cols: 4, rows: 3, h: 34, ys: [114, 160, 206] };
  });

  protected readonly windows = computed(() => {
    const { cols, rows, h, ys } = this.grid();
    const gap = cols === 3 ? 10 : 6;
    const width = (SIDE_W - gap * (cols - 1)) / cols;
    const rooms = this.rooms();
    const out: { key: number; id: string; x: number; y: number; w: number; h: number; name: string; lines: { text: string; y: number }[]; size: number; look: string }[] = [];
    for (let i = 0; i < cols * 2 * rows; i++) {
      const col = i % (cols * 2);
      const x = (col < cols ? LEFT_X : RIGHT_X) + (col % cols) * (width + gap);
      const y = ys[Math.floor(i / (cols * 2))]!;
      const room = rooms[i];
      const lines = room ? signLines(room.name) : [];
      const size = lines.length > 1 || (lines[0]?.length ?? 0) > 5 ? (cols === 3 ? 11.5 : 9.5) : (lines[0]?.length ?? 0) > 3 ? 14.5 : cols === 3 ? 17 : 15;
      const step = size + 2;
      const first = y + h / 2 + size * 0.36 - ((lines.length - 1) * step) / 2;
      const look = !room ? 'blank' : room.state === 'marked' && this.lightsOut() ? 'off' : room.state;
      out.push({ key: i, id: room?.id ?? '', x, y, w: width, h, name: room?.name ?? '', lines: lines.map((text, k) => ({ text, y: first + k * step })), size, look });
    }
    return out;
  });
}

/** "JEE Evening Batch" -> ["JEE", "Evening"]: at most two short lines that fit on a window. */
function signLines(name: string): string[] {
  if (name.length <= 5) return [name];
  const words = name.split(/[\s·,/-]+/).filter((w) => w && !/^(batch|class|std)$/i.test(w));
  const lines: string[] = [];
  for (const word of words.length ? words : [name]) {
    const last = lines[lines.length - 1];
    if (last !== undefined && last.length + word.length < 8) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines.slice(0, 2).map((l) => (l.length > 8 ? `${l.slice(0, 7)}…` : l));
}
