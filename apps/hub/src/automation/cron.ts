const months = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ');
const days = 'SUN MON TUE WED THU FRI SAT'.split(' ');

function field(source: string, min: number, max: number, names: string[] = []) {
  const values = new Set<number>();
  function value(token: string) {
    const n = /^\d+$/.test(token) ? Number(token) : names.indexOf(token.toUpperCase()) + min;
    if (n < min || n > max) throw new Error(`Expected ${min}–${max} in ${source}`);
    return n;
  }
  for (const item of source.split(',')) {
    const match = /^(\*|[a-z0-9]+)(?:-([a-z0-9]+))?(?:\/(\d+))?$/i.exec(item);
    if (!match) throw new Error(`Invalid cron field: ${source}`);
    const [, start, end, stride] = match;
    const step = Number(stride ?? 1);
    const first = start === '*' ? min : value(start);
    const last = end ? value(end) : start === '*' || stride ? max : first;
    if ((start === '*' && end) || first > last || !Number.isSafeInteger(step) || step < 1) {
      throw new Error(`Invalid cron range or step: ${item}`);
    }
    for (let i = first; i <= last; i += step) values.add(names === days ? i % 7 : i);
  }
  return values;
}

export function parseCron(expr: string) {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) throw new Error('Expected five cron fields');
  const [minute, hour, dom, month, dow] = fields;
  return {
    minute: field(minute, 0, 59), hour: field(hour, 0, 23), dom: field(dom, 1, 31),
    month: field(month, 1, 12, months), dow: field(dow, 0, 7, days),
    matchBothDays: dom.startsWith('*') || dow.startsWith('*'),
  };
}

export function humanizeCron(expr: string): string {
  const cron = parseCron(expr);
  const [minute, hour, dom, month, dow] = expr.trim().toUpperCase().split(/\s+/);
  const at = cron.minute.size === 1 && cron.hour.size === 1
    ? `at ${String([...cron.hour][0]).padStart(2, '0')}:${String([...cron.minute][0]).padStart(2, '0')}`
    : `at minute ${minute} of hour ${hour}`;
  if (dom === '*' && month === '*') {
    if (dow === '1-5' || dow === 'MON-FRI') return `Weekdays ${at}`;
    if (dow !== '*') return `${[...cron.dow].map(i => days[i]).join(', ')} ${at}`;
    if (hour === '*' && minute === '*') return 'Every minute';
    if (hour === '*' && /^\*\/\d+$/.test(minute)) return `Every ${minute.slice(2)} minutes`;
    return `Daily ${at}`;
  }
  const dates = dom === '*' ? [] : [`day ${dom}`];
  if (dow !== '*') dates.push([...cron.dow].map(i => days[i]).join(', '));
  return `${dates.join(cron.matchBothDays ? ' and ' : ' or ') || 'Daily'} in ${[...cron.month].map(i => months[i]).join(', ')} ${at}`;
}

function schedule(expr: string, tz: string) {
  const c = parseCron(expr);
  const format = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz === 'local' ? undefined : tz, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
  function local(t: number) {
    const parts = format.formatToParts(t * 60000);
    const p = Object.fromEntries(parts.map(({ type, value }) => [type, Number(value)]));
    return new Date(Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute));
  }
  return (after: Date) => {
    // Walk real instants so gaps are skipped and both occurrences of a folded minute fire.
    if (!Number.isFinite(after.getTime())) throw new Error('Invalid start date');
    const start = Math.floor(after.getTime() / 60000) + 1;
    // Eight years covers the leap-day gap across a non-leap century.
    for (let t = start; t <= start + 366 * 8 * 1440;) {
      const wall = local(t);
      const dom = c.dom.has(wall.getUTCDate());
      const dow = c.dow.has(wall.getUTCDay());
      const dayMatches = c.month.has(wall.getUTCMonth() + 1) && (c.matchBothDays ? dom && dow : dom || dow);
      const hour = wall.getUTCHours();
      const minute = wall.getUTCMinutes();
      if (dayMatches && c.hour.has(hour) && c.minute.has(minute)) return new Date(t * 60000);

      // Skip unmatched calendar units only when the offset stays constant.
      const jump = !dayMatches ? 1440 - hour * 60 - minute : !c.hour.has(hour) ? 60 - minute : 1;
      if (jump > 1 && local(t + jump).getTime() - wall.getTime() === jump * 60000) t += jump;
      else t++;
    }
    throw new Error('No matching cron date within eight years');
  };
}

export function nextCronDate(expr: string, tz = 'local', after = new Date()): Date {
  return schedule(expr, tz)(after);
}

export function getNextCronDates(expr: string, tz = 'local', count = 5, after = new Date()): Date[] {
  if (!Number.isSafeInteger(count) || count < 0) throw new Error('Invalid cron count');
  const next = schedule(expr, tz);
  return Array.from({ length: count }, () => (after = next(after)));
}

export function validateCron(expr: string, tz = 'local') {
  try {
    const nextRuns = getNextCronDates(expr, tz, 5).map(date => date.toISOString());
    return { valid: true, humanLabel: humanizeCron(expr), nextRuns } as const;
  } catch (error) {
    return { valid: false, error: String(error) } as const;
  }
}
