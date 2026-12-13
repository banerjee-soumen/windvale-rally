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

// Run checkTraffic() from the menu. These cases use local car poses and leave the race untouched.
export function checkTraffic() {
  const w = window.__wv;
  if (w?.state !== 'menu' || w.mp) throw new Error('Open the single-player menu first');
  function assert(ok, message) {
    if (!ok) throw new Error(`${w.TRACK.id} ${message}`);
  }
  const origin = { x: 0, z: 0, yaw: 0, lat: 0 };
  const ahead = w.trafficPair(origin, { ...origin, z: 4.5 }, 4.5, 24, 20);
  assert(!ahead.beside && !ahead.level, 'Same-lane follower exempted from braking');

  for (const sign of [-1, 1]) {
    // Riviera T1, lap 2, 78.20 s, and its mirror. The centres are only 1.77 m
    // apart across the road but about 2.1 m apart across the cars' headings.
    const pair = w.trafficPair({ ...origin, yaw: sign * 2.22, lat: sign * 0.77 },
      { x: sign * 2.3, z: 0.9, yaw: sign * 2.20, lat: -sign }, 1.65, 11.06, 14.73);
    assert(pair.beside && pair.established && pair.level, 'Car alongside treated as a follower through a bend');
    // A squeeze on the straight must not walk an established car over
    // the edge. A challenger still at the bumper needs to leave room.
    const edge = { ...origin, lat: sign * (w.HW - w.CAR_HW) };
    const other = { ...origin, x: -sign * 2.05, lat: edge.lat - sign * 2.05, z: 0.3 };
    const tight = w.trafficPair(edge, other, 0.3, 25, 25);
    assert(tight.level && tight.limit === edge.lat && Math.abs(tight.clearance - 0.09) < 1e-6,
      'Side pressure displaced the car at the edge');
    const nose = w.trafficPair(origin, { ...origin, x: sign * 1.8, z: 3.95, lat: sign * 1.8 }, 3.95, 28, 23);
    assert(!nose.level && !nose.established, 'Overlapping bumpers counted as a clear passing lane');
    // Final left, lap 1, 57.95 s. The challenger has reached the rear quarter.
    const rear = w.trafficPair({ ...origin, yaw: sign * 0.20, lat: -sign * 4.04 },
      { x: sign * 2.3, z: -3.6, yaw: sign * 0.14, lat: -sign * 2.04 }, -3.78, 25.87, 26.54);
    assert(rear.beside && sign * rear.side > 0, 'Lost the challenger at the rear quarter');

    // As the line sweeps into a turn, a clearance adjustment changes only
    // the offset from the line. The previous aim was one sample further back.
    const { RL, DS, N } = w, look = Math.round(16 / DS), rate = 3.5 / 180;
    let idx = 0;
    for (let i = 1; i + look < N; i++) {
      if (sign * (RL[i + look] - RL[i]) > sign * (RL[idx + look] - RL[idx])) idx = i;
    }
    const j = idx + look, dev = -sign * 0.4;
    const c = { idx, lat: RL[idx], dev: 0, hold: RL[j - 1], errW: 0 };
    const plan = { route: null, alongside: true, onLine: false, def: false, dev, wantLat: RL[idx] + dev };
    w.steerPath(c, plan, j, rate);
    assert(Math.abs(c.dev + sign * rate) < 1e-6, 'Clearance caused a jump in the steering path');
    for (let i = 0; i < 24; i++) w.steerPath(c, plan, j, rate);
    assert(Math.abs(c.dev - dev) < 1e-6 && Math.abs(c.hold - RL[j] - dev) < 1e-6,
      'Clearance was applied at the wrong point on the racing line');

    // A fixed lane near the road edge must stay put as the line moves away.
    const lane = -sign * (w.HW - w.CAR_HW - 0.3);
    c.lat = c.hold = lane;
    c.dev = lane - RL[j - 1];
    w.steerPath(c, { ...plan, alongside: false, wantLat: lane, dev: lane - RL[idx] }, j, rate);
    assert(Math.abs(c.hold - lane) < 1e-6, 'A fixed lane moved with the racing line');
  }
  return { track: w.TRACK.id, passed: true };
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
