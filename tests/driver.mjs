// From the menu in a fresh ?trace=on tab, served over HTTP, run
// await (await import('./tests/driver.mjs')).check()
export async function check() {
  const w = window.__wv;
  if (w?.state !== 'menu' || w.mp) throw new Error('Open the single-player menu first');
  const previous = document.querySelector(':is(#d0,#d1,#d2,#d3)[aria-checked="true"]');
  const before = { ...w.STATS };
  const choices = new Set(), planners = new Set(), last = new WeakMap();
  let evaluations = 0, closeReplans = 0;
  function assert(ok, message) {
    if (!ok) throw new Error(`${w.TRACK.id} ${w.raceT.toFixed(2)}s ${message}`);
  }
  function reset() {
    w.resetRace();
    assert(w.raceT === 0 && !w.trace.rows.size && !w.trace.events.length &&
      !w.trace.decisions.length && !w.trace.touches.length, 'Race history survived reset');
    assert(w.cars.every(c => c.driver === null), 'Driver state survived reset');
  }

  try {
    document.getElementById('d2').click(); // Hard, without saving settings
    w.setRoster([0], 0);
    const pole = w.cars[0], player = w.player;
    [pole.slot, player.slot] = [player.slot, pole.slot];
    reset();
    player.auto = true;
    w.setState('race');
    for (let frame = 0; frame < 900; frame++) {
      w.ff(0.05); // Nine physics steps per sample, 45 seconds in total
      for (const c of w.cars) {
        const { thr, brk } = c.in;
        assert([c.x, c.y, c.z, c.vx, c.vz, c.yaw, c.lat, c.steer, c.steerIn, thr, brk].every(Number.isFinite), `Invalid state for ${c.name}`);
        assert(thr >= 0 && thr <= 1 && brk >= 0 && brk <= 1, `Invalid pedals for ${c.name}`);
        const d = c.driver;
        if (c.human || !d?.route) continue;
        const prior = last.get(d) ?? 0;
        assert(Number.isInteger(d.evaluations) && d.evaluations >= Math.max(1, prior), `Invalid replan count for ${c.name}`);
        assert(typeof d.choice === 'string' && d.choice.length > 0, `Missing choice for ${c.name}`);
        if (d.evaluations > prior) {
          assert(d.options.length > 0 && d.options.every(x => [x.score, x.lead, x.reply].every(Number.isFinite)), 'Invalid forecast');
          for (const option of d.options) {
            if (!option.side) assert(option.lead === option.reply, 'Forecast a block before showing a side');
            if (option.setUp || option.sustain) assert(!option.wait && !option.unsafe && ['tin', 'tout'].includes(option.kind), 'Invalid slipstream pass');
            if (option.kind === 'late') assert(!option.unsafe && !option.wait && option.side && !d.cooperate, 'Invalid braking attack');
            assert(Number.isFinite(option.risk) && option.risk >= 0, 'Invalid block cost');
            if (option.risk) assert(option.side && !option.unsafe && !d.cooperate, 'Unsafe response forecast');
            if (option.sustain) assert(option.holding, 'Holding a lane without clearance');
            if (option.smoothPull) assert(!option.wait && ['tin', 'tout'].includes(option.kind), 'Invalid pull-out');
            if (option.contest) assert(option.side && !option.wait && !option.unsafe && !d.cooperate, 'Invalid entry contest');
            if (option.brakePass) assert(option.contest && ['dive', 'out'].includes(option.kind), 'Unreachable braking pass');
          }
          if (d.cooperate) assert(d.choice !== 'defend', 'Defending against a partner during a chase');
          const r = d.route;
          assert(r.late === (d.choice === 'late'), 'Stale braking profile');
          assert(r.independent === (r.late || d.brakePass), 'Mismatched braking profile');
          if (r.pull) assert(!d.pullAt && !d.fallback && ['tin', 'tout'].includes(d.choice), 'Stale pull-out profile');
          if (d.brakePass) assert(!d.fallback && !d.cooperate && ['dive', 'out'].includes(d.choice), 'Invalid braking commitment');
          if (r.late) assert(Number.isFinite(d.brakeAt) && !d.fallback, 'Invalid braking target');
          for (let j = 0; j <= r.n; j++) {
            assert(Number.isFinite(r.d[j]) && r.limit[j] > 0 && Number.isFinite(r.limit[j]), 'Invalid route');
          }
        }
        evaluations += d.evaluations - prior;
        last.set(d, d.evaluations);
        choices.add(d.choice);
        planners.add(c.id);
        if (prior && d.evaluations > prior && w.cars.some(o => o !== c && Math.abs(w.along(o) - w.along(c)) < 25)) closeReplans++;
      }
    }
    assert(Math.abs(w.raceT - 45) < 0.001 && w.trace.rows.size === w.cars.length, 'Incomplete race or trace disabled');
    assert(w.cars.every(c => w.along(c) > 100), 'A car failed to leave the grid');
    assert(closeReplans > 0, 'No repeated planning in traffic');
    assert(w.trace.decisions.every(row => row.length === 25 && row[11] > 0 &&
      (!(row[13] || row[14]) || row[12] > 0) && row[16] >= 0 &&
      (row[3] === 'late') === (row[18] === 'taken') &&
      (!row[14] || row[19]) && row[20] >= 0 && (!row[20] || !row[10]) &&
      (!row[21] || (!row[5] && ['tin', 'tout'].includes(row[3]))) &&
      (!row[23] || row[3] === 'late' || row[22]) &&
      ['none', 'traffic', 'path', 'response', 'score'].includes(row[24]) &&
      row.every((v, i) => i === 3 || i === 18 || i === 24 ? typeof v === 'string' && v.length > 0 : Number.isFinite(v))),
      'Invalid recorded forecast');
    assert(w.trace.touches.every(row => row.length === 5 && row.every(Number.isFinite) && row[0] <= row[4]),
      'Invalid contact history');
    const car = w.cars.find(c => !c.human && c.driver);
    if (car) {
      w.placeCar(car, car.idx, car.lat);
      assert(car.driver === null, 'Driver state survived placement');
    }
    const impacts = w.STATS.car - before.car, cuts = w.STATS.cuts - before.cuts;
    return { track: w.TRACK.id, seconds: 45, planners: planners.size, evaluations, closeReplans, choices: [...choices], impacts, cuts };
  } finally {
    w.setState('menu');
    previous?.click();
    w.setRoster([0], 0);
    Object.assign(w.STATS, before);
    reset();
  }
}

// Run from the same menu with checkPace(). Exercise a cautious driver on
// the back row, including a long straight where corner speed alone won't help.
export function checkPace() {
  const w = window.__wv;
  if (w?.state !== 'menu' || w.mp) throw new Error('Open the single-player menu first');
  const previous = document.querySelector('#rivalsSeg [aria-checked="true"]');
  const before = { ...w.STATS }, starts = [];
  function assert(ok, message) {
    if (!ok) throw new Error(`${w.TRACK.id} ${w.raceT.toFixed(2)}s ${message}`);
  }
  function start(level) {
    w.setState('menu');
    document.getElementById('d' + level).click();
    w.setRoster([0], 0);
    w.resetRace();
    assert(w.MATCH.active && w.MATCH.gap == null && w.MATCH.speed == null, 'Adaptive pace did not reset');
    w.player.auto = true;
    w.player.skill = w.player.skillNow = 0.45;
    w.setState('race');
  }
  try {
    let nerves;
    for (let level = 0; level < 4; level++) {
      start(level);
      const rivals = w.cars.filter(c => !c.human);
      const pace = rivals[0].skillNow;
      assert(Number.isFinite(pace) && pace > (starts.at(-1) ?? 0), 'Opening speeds out of order');
      starts.push(pace);
      w.ff(1);
      const current = rivals.map(c => c.driver.nerve);
      assert(current.every((n, i) => Number.isFinite(n) && (!nerves || nerves[i] === n)), 'Racecraft changed with opening pace');
      nerves = current;
    }
    start(0);
    const opening = w.MATCH.k, p = w.player;
    let near = 0, count = 0, slowest = opening, adjusted = false;
    for (let frame = 0; frame < 7200; frame++) {
      const prior = w.MATCH.k;
      w.ff(1 / 60); // One pace update, before a subsequent off-road hold can clear the gap
      if (w.MATCH.k !== prior) {
        // The signed gap is negative when the nearest rival is ahead.
        assert((w.MATCH.k - prior) * w.MATCH.gap > 0, 'Pace change widened the measured gap');
        adjusted = true;
      }
      slowest = Math.min(slowest, w.MATCH.k);
      if (frame % 3 !== 2) continue;
      const speed = Math.hypot(p.vx, p.vz);
      if (speed > 18) { p.vx *= 18 / speed; p.vz *= 18 / speed; }
      if (w.raceT < 20) continue;
      count++;
      if (w.cars.some(c => c !== p && Math.abs(w.along(c) - w.along(p)) < 36)) near++;
    }
    const endPace = w.MATCH.k;
    assert(adjusted, 'Field pace never changed');
    assert(near > count / 2, 'A cautious driver lost the field');
    start(0);
    assert(w.MATCH.k === opening, 'Retry inherited the last race pace');
    return { track: w.TRACK.id, starts, slowest, endPace, nearFraction: near / count };
  } finally {
    w.setState('menu');
    previous?.click();
    w.setRoster([0], 0);
    Object.assign(w.STATS, before);
    w.resetRace();
  }
}
