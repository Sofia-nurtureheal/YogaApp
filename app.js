'use strict';

// ═══════════════════════════════════════════════════════════════
//  CONSTANTS
// ═══════════════════════════════════════════════════════════════
const LM = {
  NOSE:0, L_SHOULDER:11, R_SHOULDER:12,
  L_ELBOW:13,  R_ELBOW:14,  L_WRIST:15,  R_WRIST:16,
  L_HIP:23,    R_HIP:24,    L_KNEE:25,   R_KNEE:26,
  L_ANKLE:27,  R_ANKLE:28,  L_HEEL:29,   R_HEEL:30,
  L_FOOT_INDEX:31, R_FOOT_INDEX:32,
};

const HOLD_MS            = 3000;
const PASS_FRAMES        = 10;    // consecutive passing frames to confirm a step
const CAL_COOLDOWN       = 3500;  // ms between calibration messages
const INSTR_COOLDOWN     = 3500;  // ms between corrective coaching messages
const REQUIRED_LEG_FRAMES = 6;   // consecutive frames feet must be real before coaching starts


// ═══════════════════════════════════════════════════════════════
//  MATH & VISIBILITY HELPERS
// ═══════════════════════════════════════════════════════════════
function calcAngle(A, B, C) {
  const r = Math.atan2(C.y - B.y, C.x - B.x) - Math.atan2(A.y - B.y, A.x - B.x);
  const a = Math.abs(r * 180 / Math.PI);
  return a > 180 ? 360 - a : a;
}

function calcDist(a, b) {
  return Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2);
}

// Standard landmark visibility check
function vis(lm, t = 0.3) {
  if (!lm) return false;
  return (lm.presence ?? 1) >= 0.2
      && (lm.visibility ?? 1) >= t
      && lm.x > -0.05 && lm.x < 1.05
      && lm.y > -0.05 && lm.y < 1.05;
}

function mid(a, b) { return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }

function vertAngle(top, bot) {
  return Math.abs(Math.atan2(bot.x - top.x, bot.y - top.y) * 180 / Math.PI);
}

function scoreFromAngle(angle, min, max, pad = 22) {
  const center = (min + max) / 2, half = (max - min) / 2 + pad;
  return Math.max(0, Math.min(100, Math.round(100 - (Math.abs(angle - center) / half) * 100)));
}

function inRange(v, lo, hi) { return v >= lo && v <= hi; }

// Reject MediaPipe-hallucinated ankle points: shin must be at least 15% of thigh length
function isFootReal(hip, knee, ankle) {
  if (!hip || !knee || !ankle) return false;
  return calcDist(knee, ankle) > calcDist(hip, knee) * 0.15;
}


// ═══════════════════════════════════════════════════════════════
//  POSE CHECK FUNCTIONS
// ═══════════════════════════════════════════════════════════════
function checkFeetHipWidth(lm) {
  if (!vis(lm[LM.L_HIP])  || !vis(lm[LM.R_HIP]))    return { pass: false, score: 0, note: 'hips not visible' };
  if (!vis(lm[LM.L_ANKLE])|| !vis(lm[LM.R_ANKLE]))   return { pass: false, score: 0, note: 'ankles not visible' };
  if (lm[LM.L_ANKLE].y < lm[LM.L_KNEE].y + 0.05 ||
      lm[LM.R_ANKLE].y < lm[LM.R_KNEE].y + 0.05)     return { pass: false, score: 0, note: 'ankles too close to knees' };

  const ratio = Math.abs(lm[LM.L_ANKLE].x - lm[LM.R_ANKLE].x) /
                Math.abs(lm[LM.L_HIP].x   - lm[LM.R_HIP].x);
  const pass  = inRange(ratio, 0.7, 1.4);
  const score = Math.max(0, Math.min(100, pass
    ? Math.round(100 - Math.abs(ratio - 1.0) * 120)
    : Math.round(Math.max(0, 80 - Math.abs(ratio - 1.0) * 100))));
  return { pass, score };
}

function checkKneeSoftness(lm) {
  const needed = [LM.L_HIP, LM.L_KNEE, LM.L_ANKLE, LM.R_HIP, LM.R_KNEE, LM.R_ANKLE];
  if (!needed.every(i => vis(lm[i]))) return { pass: false, score: 0 };
  const avg = (calcAngle(lm[LM.L_HIP], lm[LM.L_KNEE], lm[LM.L_ANKLE]) +
               calcAngle(lm[LM.R_HIP], lm[LM.R_KNEE], lm[LM.R_ANKLE])) / 2;
  return { pass: inRange(avg, 155, 185), score: scoreFromAngle(avg, 162, 178, 15) };
}

function checkArmsRelaxed(lm) {
  const needed = [LM.L_SHOULDER, LM.L_ELBOW, LM.L_WRIST, LM.R_SHOULDER, LM.R_ELBOW, LM.R_WRIST];
  if (!needed.every(i => vis(lm[i]))) return { pass: false, score: 0 };
  const avg = (calcAngle(lm[LM.L_SHOULDER], lm[LM.L_ELBOW], lm[LM.L_WRIST]) +
               calcAngle(lm[LM.R_SHOULDER], lm[LM.R_ELBOW], lm[LM.R_WRIST])) / 2;
  return { pass: inRange(avg, 145, 195), score: scoreFromAngle(avg, 155, 185, 20) };
}

function checkTorsoUpright(lm) {
  const needed = [LM.L_SHOULDER, LM.R_SHOULDER, LM.L_HIP, LM.R_HIP];
  if (!needed.every(i => vis(lm[i]))) return { pass: false, score: 0 };
  const tilt = vertAngle(mid(lm[LM.L_SHOULDER], lm[LM.R_SHOULDER]), mid(lm[LM.L_HIP], lm[LM.R_HIP]));
  return { pass: tilt <= 15, score: Math.max(0, Math.round(100 - tilt * 5)) };
}

function checkFeetWide(lm) {
  const needed = [LM.L_SHOULDER, LM.R_SHOULDER, LM.L_ANKLE, LM.R_ANKLE];
  if (!needed.every(i => vis(lm[i]))) return { pass: false, score: 0 };
  const ratio = Math.abs(lm[LM.L_ANKLE].x - lm[LM.R_ANKLE].x) /
                Math.abs(lm[LM.L_SHOULDER].x - lm[LM.R_SHOULDER].x);
  return { pass: ratio >= 1.15, score: Math.min(100, Math.round(ratio * 80)) };
}

function checkArmsWide(lm) {
  const needed = [LM.L_SHOULDER, LM.L_ELBOW, LM.L_WRIST, LM.R_SHOULDER, LM.R_ELBOW, LM.R_WRIST];
  if (!needed.every(i => vis(lm[i]))) return { pass: false, score: 0, note: 'arms not fully visible' };
  const shoulderSpan = Math.abs(lm[LM.L_SHOULDER].x - lm[LM.R_SHOULDER].x);
  const wristSpan    = Math.abs(lm[LM.L_WRIST].x - lm[LM.R_WRIST].x);
  const spreadRatio  = shoulderSpan > 0 ? wristSpan / shoulderSpan : 0;
  const lShY = lm[LM.L_SHOULDER].y, rShY = lm[LM.R_SHOULDER].y;
  const lHeightOk = Math.abs(lm[LM.L_WRIST].y - lShY) < 0.20;
  const rHeightOk = Math.abs(lm[LM.R_WRIST].y - rShY) < 0.20;
  const lElbow = calcAngle(lm[LM.L_SHOULDER], lm[LM.L_ELBOW], lm[LM.L_WRIST]);
  const rElbow = calcAngle(lm[LM.R_SHOULDER], lm[LM.R_ELBOW], lm[LM.R_WRIST]);
  const elbowsOk = lElbow >= 130 && rElbow >= 130;
  const pass = spreadRatio >= 2.0 && lHeightOk && rHeightOk && elbowsOk;
  const spreadScore = Math.min(100, Math.round((spreadRatio / 2.5) * 100));
  const heightScore = Math.round(
    (Math.max(0, 100 - Math.abs(lm[LM.L_WRIST].y - lShY) * 400) +
     Math.max(0, 100 - Math.abs(lm[LM.R_WRIST].y - rShY) * 400)) / 2
  );
  const elbowScore = Math.round(
    (scoreFromAngle(lElbow, 150, 190, 25) + scoreFromAngle(rElbow, 150, 190, 25)) / 2
  );
  return { pass, score: Math.round(spreadScore * 0.5 + heightScore * 0.3 + elbowScore * 0.2) };
}

function checkWideKneeBend(lm) {
  const needed = [LM.L_HIP, LM.L_KNEE, LM.L_ANKLE, LM.R_HIP, LM.R_KNEE, LM.R_ANKLE];
  if (!needed.every(i => vis(lm[i]))) return { pass: false, score: 0 };
  const avg = (calcAngle(lm[LM.L_HIP], lm[LM.L_KNEE], lm[LM.L_ANKLE]) +
               calcAngle(lm[LM.R_HIP], lm[LM.R_KNEE], lm[LM.R_ANKLE])) / 2;
  return { pass: inRange(avg, 135, 180), score: scoreFromAngle(avg, 145, 170, 20) };
}

function checkHandsOnHips(lm) {
  const needed = [LM.L_HIP, LM.R_HIP, LM.L_WRIST, LM.R_WRIST, LM.L_ELBOW, LM.R_ELBOW, LM.L_SHOULDER, LM.R_SHOULDER];
  if (!needed.every(i => vis(lm[i]))) return { pass: false, score: 0 };

  const lDist = calcDist(lm[LM.L_WRIST], lm[LM.L_HIP]);
  const rDist = calcDist(lm[LM.R_WRIST], lm[LM.R_HIP]);
  const avgA  = (calcAngle(lm[LM.L_SHOULDER], lm[LM.L_ELBOW], lm[LM.L_WRIST]) +
                 calcAngle(lm[LM.R_SHOULDER], lm[LM.R_ELBOW], lm[LM.R_WRIST])) / 2;

  const pass  = lDist < 0.20 && rDist < 0.20 && avgA > 50 && avgA < 150;
  const score = Math.round(
    (Math.max(0, 100 - ((lDist + rDist) / 2) * 400) + scoreFromAngle(avgA, 75, 120, 35)) / 2
  );
  return { pass, score };
}

function checkArmsOverhead(lm) {
  const needed = [LM.L_SHOULDER, LM.L_ELBOW, LM.R_SHOULDER, LM.R_ELBOW];
  if (!needed.every(i => vis(lm[i]))) return { pass: false, score: 0, note: 'shoulders or elbows not visible' };

  // Wrists may exit the top of the frame in a correct overhead reach —
  // accept them if they are above the frame (y < 0.08) or just barely visible.
  const wristOk = w => w && (w.presence ?? 1) >= 0.15 && ((w.visibility ?? 1) >= 0.10 || w.y < 0.08);
  const lWOk = wristOk(lm[LM.L_WRIST]);
  const rWOk = wristOk(lm[LM.R_WRIST]);

  if (lWOk && rWOk) {
    const avgS = (calcAngle(lm[LM.L_HIP], lm[LM.L_SHOULDER], lm[LM.L_WRIST]) +
                  calcAngle(lm[LM.R_HIP], lm[LM.R_SHOULDER], lm[LM.R_WRIST])) / 2;
    const avgE = (calcAngle(lm[LM.L_SHOULDER], lm[LM.L_ELBOW], lm[LM.L_WRIST]) +
                  calcAngle(lm[LM.R_SHOULDER], lm[LM.R_ELBOW], lm[LM.R_WRIST])) / 2;
    return {
      pass:  avgS >= 150 && avgE >= 145,
      score: Math.round((scoreFromAngle(avgS, 165, 200, 25) + scoreFromAngle(avgE, 168, 200, 25)) / 2),
    };
  }

  // Fallback when wrists are off-screen: check elbows are above shoulders
  // and hip→shoulder→elbow angle confirms the arm is raised.
  const lUp  = lm[LM.L_ELBOW].y < lm[LM.L_SHOULDER].y + 0.05;
  const rUp  = lm[LM.R_ELBOW].y < lm[LM.R_SHOULDER].y + 0.05;
  const lSE  = vis(lm[LM.L_HIP]) ? calcAngle(lm[LM.L_HIP], lm[LM.L_SHOULDER], lm[LM.L_ELBOW]) : 140;
  const rSE  = vis(lm[LM.R_HIP]) ? calcAngle(lm[LM.R_HIP], lm[LM.R_SHOULDER], lm[LM.R_ELBOW]) : 140;
  const avgSE = (lSE + rSE) / 2;
  return {
    pass:  lUp && rUp && avgSE >= 130,
    score: Math.min(100, Math.round(scoreFromAngle(avgSE, 140, 180, 25) * 0.6 + ((lUp ? 50 : 0) + (rUp ? 50 : 0)) * 0.4)),
  };
}

function checkChestOpen(lm) {
  const needed = [LM.L_SHOULDER, LM.R_SHOULDER, LM.L_HIP, LM.R_HIP];
  if (!needed.every(i => vis(lm[i]))) return { pass: false, score: 0 };
  const tilt = vertAngle(mid(lm[LM.L_SHOULDER], lm[LM.R_SHOULDER]), mid(lm[LM.L_HIP], lm[LM.R_HIP]));
  return { pass: tilt <= 12, score: Math.max(0, Math.round(100 - tilt * 6)) };
}
function checkLeftKneeLift(lm){

  if(!vis(lm[LM.L_KNEE]) || !vis(lm[LM.L_HIP]))
    return {pass:false,score:0};

  const pass = lm[LM.L_KNEE].y < lm[LM.L_HIP].y + 0.05;

  return {pass,score:80};
}

function checkRightKneeLift(lm){

  if(!vis(lm[LM.R_KNEE]) || !vis(lm[LM.R_HIP]))
    return {pass:false,score:0};

  const pass = lm[LM.R_KNEE].y < lm[LM.R_HIP].y + 0.05;

  return {pass,score:80};
}
function checkArmsBalance(lm){

  if(!vis(lm[LM.L_SHOULDER]) || !vis(lm[LM.L_ELBOW]) ||
     !vis(lm[LM.R_SHOULDER]) || !vis(lm[LM.R_ELBOW]))
    return {pass:false,score:0};

  const pass =
    Math.abs(lm[LM.L_SHOULDER].y-lm[LM.L_ELBOW].y) < 0.12 &&
    Math.abs(lm[LM.R_SHOULDER].y-lm[LM.R_ELBOW].y) < 0.12;

  return {
    pass,
    score: pass ? 100 : 40
  };
}
function checkRightArmForward(lm){

  if(!vis(lm[LM.R_WRIST]) || !vis(lm[LM.R_SHOULDER]))
    return {pass:false,score:0};

  const wrist = lm[LM.R_WRIST];
  const shoulder = lm[LM.R_SHOULDER];

  const armLevel = wrist.y < shoulder.y + 0.15;
  const armExtend = Math.abs(wrist.x - shoulder.x) > 0.05;

  const pass = armLevel && armExtend;

  return {
    pass,
    score: pass ? 100 : 40
  };
}

function checkLeftArmForward(lm){

  if(!vis(lm[LM.L_WRIST]) || !vis(lm[LM.L_SHOULDER]))
    return {pass:false,score:0};

  const wrist = lm[LM.L_WRIST];
  const shoulder = lm[LM.L_SHOULDER];

  const armLevel = wrist.y < shoulder.y + 0.15;
  const armExtend = Math.abs(wrist.x - shoulder.x) > 0.05;

  const pass = armLevel && armExtend;

  return {
    pass,
    score: pass ? 100 : 40
  };
}
function checkRightLegStraight(lm){
  if(!vis(lm[LM.R_HIP]) || !vis(lm[LM.R_KNEE]) || !vis(lm[LM.R_ANKLE]))
    return {pass:false,score:0};

  const angle = calcAngle(
    lm[LM.R_HIP],
    lm[LM.R_KNEE],
    lm[LM.R_ANKLE]
  );

  const pass = angle > 155;

  return {
    pass,
    score: scoreFromAngle(angle,165,180)
  };
}

function checkLeftLegStraight(lm){
  if(!vis(lm[LM.L_HIP]) || !vis(lm[LM.L_KNEE]) || !vis(lm[LM.L_ANKLE]))
    return {pass:false,score:0};

  const angle = calcAngle(
    lm[LM.L_HIP],
    lm[LM.L_KNEE],
    lm[LM.L_ANKLE]
  );

  const pass = angle > 160;

  return {
    pass,
    score: scoreFromAngle(angle,165,180)
  };
}
// ───────── Pose 4: Single Foot Balance (Right) ─────────
function checkSingleFootBalanceRight(lm){

  if(!vis(lm[LM.R_HIP]) || !vis(lm[LM.R_KNEE]) || !vis(lm[LM.R_ANKLE]))
    return {pass:false,score:0};

  const standingLegAngle = calcAngle(
    lm[LM.R_HIP],
    lm[LM.R_KNEE],
    lm[LM.R_ANKLE]
  );

  const kneeLift = lm[LM.L_KNEE].y < lm[LM.L_HIP].y;

  const armsLevel =
    Math.abs(lm[LM.L_SHOULDER].y - lm[LM.L_ELBOW].y) < 0.08 &&
    Math.abs(lm[LM.R_SHOULDER].y - lm[LM.R_ELBOW].y) < 0.08;

  const legStraight = standingLegAngle > 160;

  const pass = kneeLift && armsLevel && legStraight;

  let score = 0;
  if(kneeLift) score += 35;
  if(armsLevel) score += 30;
  if(legStraight) score += 35;

  return {pass,score};
}


// ───────── Pose 5: Single Foot Balance (Left) ─────────
function checkSingleFootBalanceLeft(lm){

  if(!vis(lm[LM.L_HIP]) || !vis(lm[LM.L_KNEE]) || !vis(lm[LM.L_ANKLE]))
    return {pass:false,score:0};

  const standingLegAngle = calcAngle(
    lm[LM.L_HIP],
    lm[LM.L_KNEE],
    lm[LM.L_ANKLE]
  );

  const kneeLift = lm[LM.R_KNEE].y < lm[LM.R_HIP].y;

  const armsLevel =
    Math.abs(lm[LM.L_SHOULDER].y - lm[LM.L_ELBOW].y) < 0.08 &&
    Math.abs(lm[LM.R_SHOULDER].y - lm[LM.R_ELBOW].y) < 0.08;

  const legStraight = standingLegAngle > 160;

  const pass = kneeLift && armsLevel && legStraight;

  let score = 0;
  if(kneeLift) score += 35;
  if(armsLevel) score += 30;
  if(legStraight) score += 35;

  return {pass,score};
}
function checkFeetShoulderWidth(lm){

  if(!vis(lm[LM.L_ANKLE]) || !vis(lm[LM.R_ANKLE]) ||
     !vis(lm[LM.L_SHOULDER]) || !vis(lm[LM.R_SHOULDER]))
    return {pass:false,score:0};

  const footWidth = Math.abs(lm[LM.L_ANKLE].x - lm[LM.R_ANKLE].x);
  const shoulderWidth = Math.abs(lm[LM.L_SHOULDER].x - lm[LM.R_SHOULDER].x);

  const ratio = footWidth / shoulderWidth;

  // relaxed condition for better detection
  const pass = ratio > 0.6 && ratio < 1.8;

  return {
    pass,
    score: pass ? 100 : 40
  };
}
function checkStanding(lm){

 if(!vis(lm[LM.L_HIP]) || !vis(lm[LM.L_KNEE]) || !vis(lm[LM.L_ANKLE]) ||
    !vis(lm[LM.R_HIP]) || !vis(lm[LM.R_KNEE]) || !vis(lm[LM.R_ANKLE]))
   return {pass:false,score:0};

 const leftAngle = calcAngle(
   lm[LM.L_HIP],
   lm[LM.L_KNEE],
   lm[LM.L_ANKLE]
 );

 const rightAngle = calcAngle(
   lm[LM.R_HIP],
   lm[LM.R_KNEE],
   lm[LM.R_ANKLE]
 );

 const pass = leftAngle > 165 && rightAngle > 165;

 return {
   pass,
   score: pass ? 100 : 40
 };
}
function checkSideView(lm){

  if(!vis(lm[LM.L_SHOULDER]) || !vis(lm[LM.R_SHOULDER]))
    return {pass:false,score:0};

  const depthDiff = Math.abs(
    lm[LM.L_SHOULDER].z - lm[LM.R_SHOULDER].z
  );

  const pass = depthDiff > 0.08;

  return {
    pass,
    score: pass ? 100 : 40
  };
}
  // ---------- SQUAT HOLD ----------
function checkSquatHold(lm){

 if(!vis(lm[LM.L_HIP]) || !vis(lm[LM.L_KNEE]) || !vis(lm[LM.L_ANKLE]) ||
    !vis(lm[LM.R_HIP]) || !vis(lm[LM.R_KNEE]) || !vis(lm[LM.R_ANKLE]))
   return {pass:false,score:0};

 const leftAngle = calcAngle(
   lm[LM.L_HIP],
   lm[LM.L_KNEE],
   lm[LM.L_ANKLE]
 );

 const rightAngle = calcAngle(
   lm[LM.R_HIP],
   lm[LM.R_KNEE],
   lm[LM.R_ANKLE]
 );

 // relaxed squat detection
 const pass = leftAngle < 155 && rightAngle < 155;

 return {
   pass,
   score: pass ? 100 : 40
 };
}
function checkHipsBack(lm){

  if(!vis(lm[LM.L_HIP]) || !vis(lm[LM.L_SHOULDER]))
    return {pass:false,score:0};

  const diff = lm[LM.L_SHOULDER].x - lm[LM.L_HIP].x;

  const pass = diff > 0.03;

  return {pass, score: pass ? 100 : 40};
}

function checkArmsForward(lm){

  if(!vis(lm[LM.L_WRIST]) || !vis(lm[LM.R_WRIST]) ||
     !vis(lm[LM.L_SHOULDER]) || !vis(lm[LM.R_SHOULDER]))
    return {pass:false,score:0};

  const leftForward = lm[LM.L_WRIST].z < lm[LM.L_SHOULDER].z;
  const rightForward = lm[LM.R_WRIST].z < lm[LM.R_SHOULDER].z;

  const pass = leftForward && rightForward;

  return {
    pass,
    score: pass ? 100 : 40
  };
}
function checkStandStraight(lm){

 const leftAngle = calcAngle(
   lm[LM.L_HIP],
   lm[LM.L_KNEE],
   lm[LM.L_ANKLE]
 );

 const rightAngle = calcAngle(
   lm[LM.R_HIP],
   lm[LM.R_KNEE],
   lm[LM.R_ANKLE]
 );


 const pass = leftAngle > 165 && rightAngle > 165;

 return {
   pass,
   score: pass ? 100 : 40
 };

}
// ---------- LUNGE ----------//
function checkTorsoUprightLunge(lm){

 if(!vis(lm[LM.L_SHOULDER]) || !vis(lm[LM.R_SHOULDER]) ||
    !vis(lm[LM.L_HIP]) || !vis(lm[LM.R_HIP]))
   return {pass:false,score:0};

 const shoulderMid = (lm[LM.L_SHOULDER].y + lm[LM.R_SHOULDER].y)/2;
 const hipMid = (lm[LM.L_HIP].y + lm[LM.R_HIP].y)/2;

 const pass = shoulderMid < hipMid;

 return {
   pass,
   score: pass ? 100 : 40
 };
}
function checkLungeRight(lm){

 const rightAngle = calcAngle(
   lm[LM.R_HIP],
   lm[LM.R_KNEE],
   lm[LM.R_ANKLE]
 );

 const leftAngle = calcAngle(
   lm[LM.L_HIP],
   lm[LM.L_KNEE],
   lm[LM.L_ANKLE]
 );

 const pass = rightAngle < 110 && leftAngle > 150;

 return {
   pass,
   score: pass ? 100 : 40
 };
}

function checkLungeLeft(lm){

 const leftAngle = calcAngle(
   lm[LM.L_HIP],
   lm[LM.L_KNEE],
   lm[LM.L_ANKLE]
 );

 const rightAngle = calcAngle(
   lm[LM.R_HIP],
   lm[LM.R_KNEE],
   lm[LM.R_ANKLE]
 );

 const pass = leftAngle < 110 && rightAngle > 150;

 return {
   pass,
   score: pass ? 100 : 40
 };
}
function checkFrontKneeBent(lm){

 if(!vis(lm[LM.R_HIP]) || !vis(lm[LM.R_KNEE]) || !vis(lm[LM.R_ANKLE]))
   return {pass:false,score:0};

 const angle = calcAngle(
   lm[LM.R_HIP],
   lm[LM.R_KNEE],
   lm[LM.R_ANKLE]
 );

 const pass = angle < 150;   // easier detection

 return {
   pass,
   score: pass ? 100 : 40
 };
}
function checkBackLegStraight(lm){

 if(!vis(lm[LM.L_HIP]) || !vis(lm[LM.L_KNEE]) || !vis(lm[LM.L_ANKLE]))
   return {pass:false,score:0};

 const angle = calcAngle(
   lm[LM.L_HIP],
   lm[LM.L_KNEE],
   lm[LM.L_ANKLE]
 );

 const pass = angle > 150;

 return {
   pass,
   score: pass ? 100 : 40
 };
}
function checkFrontKneeBentLeft(lm){

 if(!vis(lm[LM.L_HIP]) || !vis(lm[LM.L_KNEE]) || !vis(lm[LM.L_ANKLE]))
   return {pass:false,score:0};

 const angle = calcAngle(
   lm[LM.L_HIP],
   lm[LM.L_KNEE],
   lm[LM.L_ANKLE]
 );

 const pass = angle < 150;

 return {
   pass,
   score: pass ? 100 : 40
 };
}
 function checkBackLegStraightRight(lm){

 if(!vis(lm[LM.R_HIP]) || !vis(lm[LM.R_KNEE]) || !vis(lm[LM.R_ANKLE]))
   return {pass:false,score:0};

 const angle = calcAngle(
   lm[LM.R_HIP],
   lm[LM.R_KNEE],
   lm[LM.R_ANKLE]
 );

 const pass = angle > 150;

 return {
   pass,
   score: pass ? 100 : 40
 };
}
function checkRightLegForward(lm){

 if(!vis(lm[LM.R_ANKLE]) || !vis(lm[LM.L_ANKLE]))
   return {pass:false,score:0};

 const dx = Math.abs(lm[LM.R_ANKLE].x - lm[LM.L_ANKLE].x);
 const dy = Math.abs(lm[LM.R_ANKLE].y - lm[LM.L_ANKLE].y);

 const distance = Math.sqrt(dx*dx + dy*dy);

 const pass = distance > 0.20;   // feet separated

 return {
   pass,
   score: pass ? 100 : 40
 };
}
function checkLeftLegForward(lm){

 if(!vis(lm[LM.R_ANKLE]) || !vis(lm[LM.L_ANKLE]))
   return {pass:false,score:0};

 const dx = Math.abs(lm[LM.R_ANKLE].x - lm[LM.L_ANKLE].x);
 const dy = Math.abs(lm[LM.R_ANKLE].y - lm[LM.L_ANKLE].y);

 const distance = Math.sqrt(dx*dx + dy*dy);

 const pass = distance > 0.20;

 return {
   pass,
   score: pass ? 100 : 40
 };
}
function checkRightFootGrounded(lm){
  if(!vis(lm[LM.R_ANKLE]) || !vis(lm[LM.R_KNEE]))
    return {pass:false,score:0};

  const grounded = lm[LM.R_ANKLE].y > lm[LM.R_KNEE].y - 0.02;

  return {
    pass: grounded,
    score: grounded ? 100 : 40
  };
}

function checkLeftFootGrounded(lm){
  if(!vis(lm[LM.L_ANKLE]) || !vis(lm[LM.L_KNEE]))
    return {pass:false,score:0};

  const grounded = lm[LM.L_ANKLE].y > lm[LM.L_KNEE].y - 0.02;

  return {
    pass: grounded,
    score: grounded ? 100 : 40
  };
}

// ═══════════════════════════════════════════════════════════════
//  POSE DEFINITIONS
// ═══════════════════════════════════════════════════════════════
const POSES = {
  neutral_athletic: {
    id: 'neutral_athletic',
    name: 'Neutral Athletic Stance',
    desc: 'A fundamental ready position with soft knees, relaxed arms, and upright torso.',
    steps: [
      { label: 'Foot Position',   instruction: 'Stand with your feet hip-width apart.',           corrective: 'Adjust your feet to be hip-width apart.',             confirmText: 'Good foot position.',     check: checkFeetHipWidth  },
      { label: 'Knee Softness',   instruction: 'Soften your knees — do not lock them.',           corrective: 'Soften your knees, avoid locking them straight.',     confirmText: 'Nice soft knees.',         check: checkKneeSoftness  },
      { label: 'Arm Relaxation',  instruction: 'Let your arms hang relaxed at your sides.',       corrective: 'Relax your arms and let them hang naturally.',         confirmText: 'Arms look relaxed.',       check: checkArmsRelaxed   },
      { label: 'Torso Alignment', instruction: 'Stand tall — keep your torso upright.',           corrective: 'Engage your core and stand tall without leaning.',     confirmText: 'Great posture.',           check: checkTorsoUpright  },
    ],
  },
  wide_stance: {
    id: 'wide_stance',
    name: 'Wide Stance Hold',
    desc: 'A grounding power stance — feet wide, knees bent, hands on hips.',
    steps: [
      { label: 'Foot Width',    instruction: 'Step your feet wide — wider than your shoulders.', corrective: 'Step wider — feet should be beyond shoulder width.',   confirmText: 'Great wide stance.',       check: checkFeetWide      },
      { label: 'Knee Bend',     instruction: 'Bend your knees and sink into the stance.',         corrective: 'Bend your knees more and sink lower.',                confirmText: 'Good knee bend.',          check: checkWideKneeBend  },
      { label: 'Hand Position', instruction: 'Place both hands firmly on your hips.',             corrective: 'Bring your hands to your hips, fingers forward.',     confirmText: 'Hands on hips — perfect.', check: checkHandsOnHips   },
    ],
  },
  overhead_reach: {
    id: 'overhead_reach',
    name: 'Overhead Reach Hold',
    desc: 'Full-body stretch reaching both arms overhead. Opens the chest and improves shoulder mobility.',
    steps: [
      { label: 'Base Stance',    instruction: 'Stand with your feet hip-width apart.',            corrective: 'Adjust your feet to hip-width apart.',                confirmText: 'Good foot position.',     check: checkFeetHipWidth  },
      { label: 'Arms Overhead',  instruction: 'Raise both arms overhead — reach for the ceiling.',corrective: 'Raise your arms fully and straighten your elbows.',   confirmText: 'Arms up — excellent.',     check: checkArmsOverhead  },
      { label: 'Chest Openness', instruction: 'Open your chest and keep your torso tall.',        corrective: 'Open your chest and avoid rounding your upper back.', confirmText: 'Beautiful open chest.',   check: checkChestOpen     },
    ],
  },
  single_foot_right:{
  id:'single_foot_right',
  name:'Single Foot Balance (Right)',
  desc:'Balance on your right foot while lifting the left knee and extending arms for stability.',
  steps:[
    {
      label:'Right Foot Grounded',
      instruction:'Stand firmly on your right foot.',
      corrective:'Keep your right foot stable on the ground.',
      confirmText:'Good base!',
      check:checkRightFootGrounded
    },
    {
      label:'Left Knee Lift',
      instruction:'Lift your left knee towards your chest.',
      corrective:'Lift your knee higher.',
      confirmText:'Nice knee lift!',
      check:checkLeftKneeLift
    },
    {
      label:'Arm Balance',
      instruction:'Extend your arms out to the sides parallel to the floor.',
      corrective:'Raise your arms sideways for balance.',
      confirmText:'Great balance!',
      check:checkArmsBalance
    }
  ]
},

single_foot_left:{
  id:'single_foot_left',
  name:'Single Foot Balance (Left)',
  desc:'Balance on your left foot while lifting the right knee and extending arms for stability.',
  steps:[
    {
      label:'Left Foot Grounded',
      instruction:'Stand firmly on your left foot.',
      corrective:'Keep your left foot stable.',
      confirmText:'Good base!',
      check:checkLeftFootGrounded
    },
    {
      label:'Right Knee Lift',
      instruction:'Lift your right knee towards your chest.',
      corrective:'Lift your knee higher.',
      confirmText:'Nice knee lift!',
      check:checkRightKneeLift
    },
    {
      label:'Arm Balance',
      instruction:'Extend your arms out to the sides parallel to the floor.',
      corrective:'Raise your arms sideways.',
      confirmText:'Great balance!',
      check:checkArmsBalance
    }
  ]
},

single_leg_arm_right: {
  id:'single_leg_arm_right',
  name:'Single-Leg Balance + Arm Reach (Right)',
  desc:'Stand on right leg, lift left knee and extend right arm forward.',
  steps:[
    {
      label:'Right Leg Balance',
      instruction:'Stand on your right leg.',
      corrective:'Keep your right leg straight.',
      confirmText:'Right leg stable.',
      check:checkRightLegStraight
    },
    {
      label:'Left Knee Lift',
      instruction:'Lift your left knee slightly.',
      corrective:'Raise your left knee.',
      confirmText:'Left knee lifted.',
      check:checkLeftKneeLift
    },
    {
      label:'Right Arm Reach',
      instruction:'Extend your right arm forward.',
      corrective:'Reach your right arm forward.',
      confirmText:'Nice arm reach.',
      check:checkRightArmForward
    }
  ]
},

single_leg_arm_left: {
  id:'single_leg_arm_left',
  name:'Single-Leg Balance + Arm Reach (Left)',
  desc:'Stand on left leg, lift right knee and extend left arm forward.',
  steps:[
    {
      label:'Left Leg Balance',
      instruction:'Stand on your left leg.',
      corrective:'Keep your left leg straight.',
      confirmText:'Left leg stable.',
      check:checkLeftLegStraight
    },
    {
      label:'Right Knee Lift',
      instruction:'Lift your right knee slightly.',
      corrective:'Raise your right knee.',
      confirmText:'Right knee lifted.',
      check:checkRightKneeLift
    },
    {
      label:'Left Arm Reach',
      instruction:'Extend your left arm forward.',
      corrective:'Reach your left arm forward.',
      confirmText:'Nice arm reach.',
      check:checkLeftArmForward
    }
  ]
},
squat_hold:{
id:'squat_hold',
name:'Squat Hold',
desc:'Perform a controlled squat while facing sideways.',

steps:[

{
label:'Turn Sideways',
instruction:'Turn your body sideways to the camera.',
corrective:'Rotate your body sideways.',
confirmText:'Good side view.',
check:checkSideView
},

{
label:'Feet Shoulder Width',
instruction:'Keep feet shoulder width apart.',
corrective:'Adjust feet width.',
confirmText:'Feet position correct.',
check:checkFeetShoulderWidth
},

{
label:'Squat Down',
instruction:'Bend knees into a squat.',
corrective:'Bend your knees more.',
confirmText:'Nice squat depth.',
check:checkSquatHold
},

{
label:'Arms Forward',
instruction:'Extend your arms forward.',
corrective:'Reach your arms forward.',
confirmText:'Great balance.',
check:checkArmsForward
}

]
},
squat_transition:{
id:'squat_transition',
name:'Squat to Stand',
desc:'Squat down then stand back up.',

steps:[

{
label:'Side View',
instruction:'Turn sideways to the camera.',
corrective:'Rotate sideways.',
confirmText:'Good side view.',
check:checkSideView
},

{
label:'Squat Down',
instruction:'Lower into a squat.',
corrective:'Bend your knees.',
confirmText:'Nice squat.',
check:checkSquatHold
},

{
label:'Stand Up',
instruction:'Stand back up fully.',
corrective:'Straighten your legs.',
confirmText:'Good stand.',
check:checkStanding
}

]
},
lunge_right:{
id:'lunge_right',
name:'Lunge Hold Right',
desc:'Step forward with right leg into a lunge.',
steps:[

{
label:'Side View',
instruction:'Turn sideways to camera.',
corrective:'Rotate sideways.',
confirmText:'Good view.',
check:checkSideView
},

{
label:'Right Leg Forward',
instruction:'Step your right leg forward.',
corrective:'Move right foot forward.',
confirmText:'Nice step.',
check:checkRightLegForward
},

{
label:'Right Knee Bent',
instruction:'Bend your right knee.',
corrective:'Bend the front knee more.',
confirmText:'Good knee bend.',
check:checkFrontKneeBent
},

{
label:'Back Leg Extended',
instruction:'Keep back leg straight.',
corrective:'Extend your back leg.',
confirmText:'Great lunge.',
check:checkBackLegStraight
},

{
label:'Torso Upright',
instruction:'Keep torso upright.',
corrective:'Lift your chest.',
confirmText:'Perfect posture.',
check:checkTorsoUprightLunge
}

]
},

lunge_left:{
id:'lunge_left',
name:'Lunge Hold Left',
desc:'Step forward with left leg into a lunge.',
steps:[

{
label:'Side View',
instruction:'Turn sideways to camera.',
corrective:'Rotate sideways.',
confirmText:'Good view.',
check:checkSideView
},

{
label:'Left Leg Forward',
instruction:'Step your left leg forward.',
corrective:'Move left foot forward.',
confirmText:'Nice step.',
check:checkLeftLegForward
},

{
label:'Left Knee Bent',
instruction:'Bend your left knee.',
corrective:'Bend the front knee more.',
confirmText:'Good knee bend.',
check:checkFrontKneeBentLeft
},

{
label:'Back Leg Extended',
instruction:'Keep back leg straight.',
corrective:'Extend your back leg.',
confirmText:'Great lunge.',
check:checkBackLegStraightRight
},

{
label:'Torso Upright',
instruction:'Keep torso upright.',
corrective:'Lift chest.',
confirmText:'Perfect posture.',
check:checkTorsoUprightLunge
},

],
},
  star_hold: {
    id: 'star_hold',
    name: 'Star Hold',
    desc: 'Iconic full-body star shape — feet wide, both arms extended straight out to the sides.',
    steps: [
      { label: 'Feet Wide',  instruction: 'Step your feet wide — beyond shoulder width.',  corrective: 'Spread your feet wider, past your shoulders.',        confirmText: 'Great wide stance.',       check: checkFeetWide    },
      { label: 'Arms Out',   instruction: 'Extend both arms straight out to your sides.',  corrective: 'Raise your arms to shoulder height and extend them.', confirmText: 'Arms wide — perfect star!', check: checkArmsWide    },
      { label: 'Torso Tall', instruction: 'Stand tall and keep your torso upright.',       corrective: 'Engage your core — stand tall without leaning.',      confirmText: 'Great upright posture.',   check: checkTorsoUpright },
    ],
  },

  high_plank: {
    id: 'high_plank',
    name: 'High Plank Hold',
    desc: 'Full plank on straight arms — body forms a straight line from head to heels. Turn sideways to the camera.',
    sideView: true,
    steps: [
      { label: 'Shoulder Stack', instruction: 'Place hands directly under your shoulders.',          corrective: 'Shift hands until wrists are directly below your shoulders.',         confirmText: 'Shoulders stacked.',    check: checkShoulderStack  },
      { label: 'Arms Extended',  instruction: 'Fully straighten your arms — lock out your elbows.', corrective: 'Extend your arms completely — no bent elbows.',                       confirmText: 'Arms fully extended.',  check: checkArmsExtended   },
      { label: 'Body Alignment', instruction: 'Form a straight line from head to heels.',            corrective: 'Brace your core and glutes — align hips with shoulders and ankles.', confirmText: 'Perfect alignment!',    check: checkPlankAlignment },
      { label: 'Hips Level',     instruction: 'Keep hips level — not sagging or piking up.',        corrective: 'Squeeze glutes to lift if sagging, or lower slowly if piking.',       confirmText: 'Hips are level.',       check: checkHipHeight      },
    ],
  },

  forearm_plank: {
    id: 'forearm_plank',
    name: 'Forearm Plank Hold',
    desc: 'Plank on forearms — elbows under shoulders, body straight. Turn sideways to the camera.',
    sideView: true,
    steps: [
      { label: 'Forearms Down',  instruction: 'Place forearms flat on the ground — elbows under shoulders.', corrective: 'Press both elbow and wrist flat — full forearm on the ground.',    confirmText: 'Forearms are down.',    check: checkForearmDown    },
      { label: 'Shoulder Stack', instruction: 'Stack shoulders directly over your elbows.',                  corrective: 'Shift forward or back until shoulders are over elbows.',           confirmText: 'Shoulders stacked.',    check: checkElbowUnderShoulder  },
      { label: 'Body Alignment', instruction: 'Form a straight line from head to heels.',                    corrective: 'Engage your core — keep hips in line with shoulders and ankles.', confirmText: 'Perfect alignment!',    check: checkPlankAlignment },
      { label: 'Hips Level',     instruction: 'Hold hips level — not sagging or piking.',                   corrective: 'Squeeze glutes and brace core to keep hips level.',               confirmText: 'Hips are level.',       check: checkHipHeight      },
    ],
  },
};

const FEEDBACK_TIPS = {
  'Foot Position':   'Adjust your stance width to align with your hips.',
  'Knee Softness':   'Keep a very slight bend in the knees — do not lock them.',
  'Arm Relaxation':  'Drop your arms naturally without tension.',
  'Torso Alignment': 'Engage your core and stand tall.',
  'Foot Width':      'Step out further — feet should be wider than your shoulders.',
  'Knee Bend':       'Sink deeper into the stance by bending your knees more.',
  'Hand Position':   'Press your hands on your hips, fingers forward.',
  'Arms Overhead':   'Extend your arms fully and straighten your elbows.',
  'Chest Openness':  'Avoid rounding your upper back — open up through the chest.',
  'Base Stance':     'Make sure your feet are hip-width and evenly grounded.',
  'Shoulder Stack':  'Shift your hands/elbows until directly below your shoulders.',
  'Arms Extended':   'Lock out both elbows fully — push the floor away.',
  'Body Alignment':  'One rigid plank — brace abs and glutes, align hips with shoulders and ankles.',
  'Hips Level':      'If hips sag, squeeze your glutes. If they pike, lower them slowly.',
  'Forearms Down':   'Press the entire forearm flat — both elbow and wrist on the ground.',
  'Feet Wide':       'Step out further — feet should be wider than your shoulders.',
  'Arms Out':        'Lift your arms to shoulder height and extend them straight out to the sides.',
  'Torso Tall':      'Engage your core, stand tall, and avoid leaning to either side.',
};


// ═══════════════════════════════════════════════════════════════
//  CALIBRATION
// ═══════════════════════════════════════════════════════════════
let _cal = { missingAnkle: 0, tooClose: 0, tooFar: 0 };
const resetCal = () => { _cal = { missingAnkle: 0, tooClose: 0, tooFar: 0 }; };

// Full calibration — used only at session start (before coaching begins).
function runCalibration(landmarks) {
  if (!landmarks?.length) return { ready: false, message: 'Please step into frame so your full body is visible.' };

  const REQUIRED = [LM.NOSE, LM.L_SHOULDER, LM.R_SHOULDER, LM.L_HIP, LM.R_HIP, LM.L_KNEE, LM.R_KNEE, LM.L_ANKLE, LM.R_ANKLE];
  const ANKLES   = new Set([LM.L_ANKLE, LM.R_ANKLE]);

  for (const idx of REQUIRED) {
    const lm = landmarks[idx];
    const ok = ANKLES.has(idx) ? (lm?.x != null && lm?.y != null) : vis(lm);
    if (!ok) {
      if (ANKLES.has(idx)) {
        if (++_cal.missingAnkle > 5) return { ready: false, message: 'Ankle not detected — bring your feet into view.' };
        return { ready: false, message: null };
      }
      return { ready: false, message: idx === LM.NOSE ? 'Make sure your face is visible and facing the camera.' : 'Step back so your full body is visible.' };
    }
  }
  _cal.missingAnkle = 0;

  const lA = landmarks[LM.L_ANKLE], rA = landmarks[LM.R_ANKLE];
  const lK = landmarks[LM.L_KNEE],  rK = landmarks[LM.R_KNEE];
  if ((lA && lK && lA.y < lK.y + 0.02) || (rA && rK && rA.y < rK.y + 0.02))
    return { ready: false, message: 'Bring your feet a bit lower into frame.' };

  const span = Math.abs(landmarks[LM.L_SHOULDER].x - landmarks[LM.R_SHOULDER].x);
  if (span > 0.30) {
    _cal.tooFar = 0;
    if (++_cal.tooClose >= 8) return { ready: false, message: 'Move farther from the camera.' };
    return { ready: false, message: null };
  }
  if (span < 0.10) {
    _cal.tooClose = 0;
    if (++_cal.tooFar >= 8) return { ready: false, message: 'Move closer to the camera.' };
    return { ready: false, message: null };
  }
  _cal.tooClose = _cal.tooFar = 0;

  const noseX = landmarks[LM.NOSE].x;
  const shCX  = (landmarks[LM.L_SHOULDER].x + landmarks[LM.R_SHOULDER].x) / 2;
  if (Math.abs(noseX - shCX) > 0.12) return { ready: false, message: 'Face the camera directly.' };

  return { ready: true, message: null };
}

// Mid-pose calibration — skips distance and facing checks because arm
// movements (especially overhead reach) shift shoulder span and nose
// alignment, causing false "move closer / face camera" warnings mid-session.
// ═══════════════════════════════════════════════════════════════
//  SIDE-VIEW CALIBRATION  (planks)
// ═══════════════════════════════════════════════════════════════
let _sideCal = { missingCore: 0, stableFrames: 0 };
const resetSideCal = () => { _sideCal = { missingCore: 0, stableFrames: 0 }; };
const SIDE_STABLE_FRAMES = 25;

function runSideCalibration(landmarks) {
  if (!landmarks) return { ready: false, message: 'No pose detected.' };
  const L = landmarks;

  const core = [LM.L_SHOULDER, LM.R_SHOULDER, LM.L_HIP, LM.R_HIP];
  if (!core.every(i => L[i] && L[i].x != null && L[i].z != null)) {
    _sideCal.stableFrames = 0;
    if (++_sideCal.missingCore > 5) return { ready: false, message: 'Full body not visible — move back.' };
    return { ready: false, message: null };
  }
  _sideCal.missingCore = 0;

  // PRIMARY: Z-axis depth difference
  // Facing camera: both shoulders at same z → zDiff ≈ 0
  // Turned 90°:    one shoulder much closer → zDiff is large
  const shZdiff  = Math.abs(L[LM.L_SHOULDER].z - L[LM.R_SHOULDER].z);
  const hipZdiff = Math.abs(L[LM.L_HIP].z - L[LM.R_HIP].z);

  // SECONDARY: X-span collapse (shoulders overlap horizontally when side-on)
  const shXspan = Math.abs(L[LM.L_SHOULDER].x - L[LM.R_SHOULDER].x);

  // Both must agree
  const depthSignal = shZdiff > 0.15 && hipZdiff > 0.10;
  const spanSignal  = shXspan < 0.15;
  const isSideOn    = depthSignal && spanSignal;

  if (!isSideOn) {
    _sideCal.stableFrames = 0;
    const progress = Math.round(Math.max(0, Math.min(100, (1 - shXspan / 0.22) * 100)));
    return { ready: false, message: `Turn sideways — rotate 90° to face the side. (${progress}% there)` };
  }

  // Side-on this frame — count consecutive stable frames
  _sideCal.stableFrames++;
  if (_sideCal.stableFrames < SIDE_STABLE_FRAMES) {
    const remaining = SIDE_STABLE_FRAMES - _sideCal.stableFrames;
    return { ready: false, message: `Good — hold still sideways… (${remaining})` };
  }

  // Stable sideways confirmed — shoulder with lower z is closer to camera
  coach.detectedSide = L[LM.L_SHOULDER].z <= L[LM.R_SHOULDER].z ? 'left' : 'right';
  return { ready: true, message: null };
}

function runMidSideCalibration(landmarks) {
  if (!landmarks) return { ready: false, message: 'No pose detected.' };
  const core = [LM.L_SHOULDER, LM.R_SHOULDER, LM.L_HIP, LM.R_HIP];
  if (!core.every(i => landmarks[i] && landmarks[i].x != null))
    return { ready: false, message: 'Core landmarks lost — reposition.' };
  return { ready: true };
}

// Returns near-side landmark indices based on detectedSide
function sideIdx() {
  const left = coach.detectedSide !== 'right';
  return {
    shoulder: left ? LM.L_SHOULDER : LM.R_SHOULDER,
    elbow:    left ? LM.L_ELBOW    : LM.R_ELBOW,
    wrist:    left ? LM.L_WRIST    : LM.R_WRIST,
    hip:      left ? LM.L_HIP      : LM.R_HIP,
    knee:     left ? LM.L_KNEE     : LM.R_KNEE,
    ankle:    left ? LM.L_ANKLE    : LM.R_ANKLE,
  };
}

// ── PLANK POSITION GATE ───────────────────────────────────────
// Checks person is actually horizontal on the ground with legs extended.
// Catches: standing, kneeling, and half-plank positions.
function checkPlankPosition(lm) {
  const s = sideIdx();
  if (!lm[s.shoulder] || !lm[s.hip] || !lm[s.ankle] || !lm[s.knee])
    return 'Get into plank position on the ground.';

  // ── Check 1: Body must be roughly horizontal ──
  // vertSpread = how far ankle is below shoulder in frame
  // Standing: ~0.55+  |  Kneeling: ~0.35–0.50  |  Full plank: < 0.30
  const vertSpread = lm[s.ankle].y - lm[s.shoulder].y;
  if (vertSpread > 0.42)
    return 'Get down on the ground — place your hands/forearms on the floor.';

  // ── Check 2: Knees must NOT be on the ground ──
  // When kneeling, the knee drops LOWER (higher y) than the ankle.
  // In a proper plank, knee y ≈ between hip y and ankle y (inline).
  // Kneeling signal: knee.y > ankle.y + threshold (knee below ankle in frame).
  const kneeDropBelowAnkle = lm[s.knee].y - lm[s.ankle].y;
  if (kneeDropBelowAnkle > 0.06)
    return 'Lift your knees off the ground — extend your legs fully into plank.';

  // ── Check 3: Hips not still too high (half-plank / piking) ──
  if (vertSpread > 0.30)
    return 'Come lower — extend your legs out behind you into a full plank.';

  return null; // position OK — full plank confirmed
}

// ── Side-view step check functions ────────────────────────────
function checkShoulderStack(lm) {
  const s = sideIdx();
  if (!lm[s.shoulder] || !lm[s.wrist] || !lm[s.hip]) return { pass: false, score: 0 };
  const torsoH = Math.abs(lm[s.shoulder].y - lm[s.hip].y) || 0.1;
  const xOff   = Math.abs(lm[s.wrist].x - lm[s.shoulder].x) / torsoH;
  const wristBelow = lm[s.wrist].y > lm[s.shoulder].y;
  const pass = wristBelow && xOff < 0.35;
  return { pass, score: Math.max(0, Math.round(100 - xOff * 200)) };
}

// For FOREARM PLANK — elbow (not wrist) should be below shoulder
function checkElbowUnderShoulder(lm) {
  const s = sideIdx();
  if (!lm[s.shoulder] || !lm[s.elbow] || !lm[s.hip]) return { pass: false, score: 0 };
  const torsoH     = Math.abs(lm[s.shoulder].y - lm[s.hip].y) || 0.1;
  const xOff       = Math.abs(lm[s.elbow].x - lm[s.shoulder].x) / torsoH;
  const elbowBelow = lm[s.elbow].y > lm[s.shoulder].y;
  const pass       = elbowBelow && xOff < 0.45;
  return { pass, score: Math.max(0, Math.round(100 - xOff * 180)) };
}

function checkArmsExtended(lm) {
  const s = sideIdx();
  if (!lm[s.shoulder] || !lm[s.elbow] || !lm[s.wrist]) return { pass: false, score: 0 };
  const angle = calcAngle(lm[s.shoulder], lm[s.elbow], lm[s.wrist]);
  return { pass: angle >= 155, score: scoreFromAngle(angle, 155, 185) };
}

function checkPlankAlignment(lm) {
  const s = sideIdx();
  if (!lm[s.shoulder] || !lm[s.hip] || !lm[s.ankle]) return { pass: false, score: 0 };
  const angle = calcAngle(lm[s.shoulder], lm[s.hip], lm[s.ankle]);
  return { pass: angle >= 160, score: scoreFromAngle(angle, 160, 185) };
}

function checkHipHeight(lm) {
  const s = sideIdx();
  if (!lm[s.hip] || !lm[s.ankle] || !lm[s.shoulder]) return { pass: false, score: 0 };
  const drop    = lm[s.ankle].y - lm[s.hip].y;
  const notSag  = drop >= 0.10;
  const notPike = (lm[s.hip].y - lm[s.shoulder].y) < 0.12;
  const pass  = notSag && notPike;
  const score = notSag ? (notPike ? 100 : 60) : Math.max(0, Math.round(drop * 600));
  return { pass, score };
}

function checkForearmDown(lm) {
  const s = sideIdx();
  if (!lm[s.elbow] || !lm[s.wrist]) return { pass: false, score: 0 };
  const elbowLow = lm[s.elbow].y > 0.55;
  const wristLow = lm[s.wrist].y > 0.55;
  const yDiff    = Math.abs(lm[s.elbow].y - lm[s.wrist].y);
  const flat     = yDiff < 0.14;
  const pass  = elbowLow && wristLow && flat;
  return { pass, score: pass ? 100 : Math.max(0, 100 - Math.round(yDiff * 500)) };
}

function runMidPoseCalibration(landmarks) {
  if (!landmarks?.length) return { ready: false, message: 'Please stay in frame.' };
  const CORE = [LM.L_SHOULDER, LM.R_SHOULDER, LM.L_HIP, LM.R_HIP, LM.L_KNEE, LM.R_KNEE];
  for (const idx of CORE) {
    if (!vis(landmarks[idx])) return { ready: false, message: 'Step back so your full body is visible.' };
  }
  return { ready: true, message: null };
}


// ═══════════════════════════════════════════════════════════════
//  TTS
// ═══════════════════════════════════════════════════════════════
let _lastSpoken = '';

// Chrome kills speechSynthesis after ~15s of silence — keepalive every 10s
setInterval(() => {
  if (window.speechSynthesis.paused) window.speechSynthesis.resume();
}, 10000);

function speak(text, force = false) {
  if (!text) return;
  if (!force && text === _lastSpoken) return;
  if (force) window.speechSynthesis.cancel();
  else if (window.speechSynthesis.speaking) return;
  _lastSpoken = text;
  const u = new SpeechSynthesisUtterance(text);
  u.rate = 0.9; u.pitch = 1.0; u.volume = 1.0;
  const v = window.speechSynthesis.getVoices()
    .find(x => x.name.toLowerCase().includes('google') || x.name.toLowerCase().includes('natural') || x.name.toLowerCase().includes('samantha'));
  if (v) u.voice = v;
  window.speechSynthesis.speak(u);
}


// ═══════════════════════════════════════════════════════════════
//  FEEDBACK GENERATION
// ═══════════════════════════════════════════════════════════════
function generateFeedback(poseName, stepResults, completed) {
  const total   = stepResults.length ? Math.round(stepResults.reduce((s, r) => s + r.score, 0) / stepResults.length) : 0;
  const good    = stepResults.filter(r => r.score >= 70);
  const improve = stepResults.filter(r => r.score < 70);
  const color   = total >= 80 ? '#059669' : total >= 60 ? '#d97706' : '#dc2626';

  let html = `
    <div class="fb-card">
      <div class="fb-header">
        <div>
          <div class="fb-pose-name">${poseName}</div>
          <span class="fb-badge ${completed ? 'fb-badge--complete' : 'fb-badge--stopped'}">${completed ? '✓ Completed' : '⚠ Stopped Early'}</span>
        </div>
        <div class="fb-accuracy" style="color:${color}">${total}%
          <span class="fb-accuracy-label">accuracy</span>
        </div>
      </div>
      <div class="fb-bar-wrap"><div class="fb-bar" style="width:${total}%;background:${color}"></div></div>`;

  if (!completed) html += `<p class="fb-partial-note">Stopped early — feedback covers what was captured.</p>`;

  if (good.length) {
    html += `<div class="fb-section fb-good"><div class="fb-section-title">✅ What you did well</div><ul>`;
    good.forEach(r => { html += `<li><strong>${r.label}</strong> — ${r.score}/100</li>`; });
    html += `</ul></div>`;
  }
  if (improve.length) {
    html += `<div class="fb-section fb-improve"><div class="fb-section-title">🎯 Needs improvement</div><ul>`;
    improve.forEach(r => { html += `<li><strong>${r.label}</strong> — ${r.score}/100. ${FEEDBACK_TIPS[r.label] ?? ''}</li>`; });
    html += `</ul></div>`;
  }
  if (!stepResults.length) html += `<p class="fb-partial-note">No pose data collected before the session ended.</p>`;

  return { html: html + `</div>`, accuracy: total };
}


// ═══════════════════════════════════════════════════════════════
//  COACH  (Finite State Machine)
//  States: idle → calibrating → coaching → holding → complete / stopped
// ═══════════════════════════════════════════════════════════════
let coach = {
  state: 'idle', pose: null,
  stepIdx: 0, passCount: 0, stepResults: [],
  holdStart: 0, lastCalMsg: 0, lastInstrMsg: 0,
  advancing: false, legsOk: 0,
  detectedSide: null,
};

function coachStart(poseDef) {
  _lastSpoken = '';
  resetCal();
  resetSideCal();
  renderPoseCard(poseDef);
  Object.assign(coach, {
    state: 'calibrating', pose: poseDef,
    stepIdx: 0, passCount: 0, stepResults: [],
    holdStart: 0, lastCalMsg: 0, lastInstrMsg: 0,
    advancing: false, legsOk: 0,
    detectedSide: null,
  });
  setUI('calibrating');
  const isSide = !!poseDef.sideView;
  const calMsg = isSide
    ? 'Turn sideways to the camera — face the side so your full body is visible.'
    : 'Calibrating… step into frame so your full body is visible.';
  setOverlay(calMsg, 'info');
  speak(isSide
    ? 'Please turn sideways so the camera can see your full body from the side.'
    : 'Please step into frame so your full body is visible.');
  renderPoseSteps();
  hideConfRing();
  hideHoldRing();
}

function coachStop() {
  if (['idle', 'complete', 'stopped'].includes(coach.state)) return;
  coach.state = 'stopped';
  setUI('stopped');
  speak('Stopping. Generating your feedback.', true);
  setOverlay('Stopped — generating feedback…', 'info');
  hideConfRing();
  hideHoldRing();
  emitFeedback(false);
}

function coachUpdate(landmarks, calibResult) {
  const s = coach.state;
  if (s === 'idle' || s === 'complete' || s === 'stopped') return;

  // ── Calibration phase ──
  if (s === 'calibrating') {
    if (calibResult.ready) {
      coach.state = 'coaching';
      setUI('coaching');
      speakStep();
    } else if (calibResult.message) {
      setOverlay(calibResult.message, 'warning'); // always update — live countdown
      const now = Date.now();
      if (now - coach.lastCalMsg >= CAL_COOLDOWN) {
        coach.lastCalMsg = now;
        speak(calibResult.message);
      }
    }
    return;
  }

  // ── Coaching phase ──
  if (s === 'coaching') {
    if (!landmarks || coach.advancing) return;

    // Gate: sideView poses use plank-position check; others use foot-real gate
    if (coach.pose.sideView) {
      const plankMsg = checkPlankPosition(landmarks);
      if (plankMsg) {
        setOverlay(plankMsg, 'warning');
        const now = Date.now();
        if (now - coach.lastInstrMsg >= INSTR_COOLDOWN) {
          coach.lastInstrMsg = now;
          speak(plankMsg);
        }
        coach.passCount = 0;
        hideConfRing();
        return;
      }
    } else {
      const lAnk = landmarks[LM.L_ANKLE], rAnk = landmarks[LM.R_ANKLE];
      const leftOk  = vis(lAnk)  && isFootReal(landmarks[LM.L_HIP],  landmarks[LM.L_KNEE],  lAnk);
      const rightOk = vis(rAnk) && isFootReal(landmarks[LM.R_HIP], landmarks[LM.R_KNEE], rAnk);
      coach.legsOk = (leftOk && rightOk) ? coach.legsOk + 1 : 0;

      if (coach.legsOk < REQUIRED_LEG_FRAMES) {
        setOverlay('Step back — your full body needs to be visible.', 'warning');
        const now = Date.now();
        if (now - coach.lastInstrMsg >= INSTR_COOLDOWN) {
          coach.lastInstrMsg = now;
          speak("I can't see your feet. Step back until your whole body is in frame.");
        }
        hideConfRing();
        return;
      }
    }

    // Mid-pose calibration (lightweight — skips distance/facing checks)
    const midCal = coach.pose.sideView ? runMidSideCalibration(landmarks) : runMidPoseCalibration(landmarks);
    if (!midCal.ready) {
      coach.passCount = 0;
      const now = Date.now();
      if (now - coach.lastInstrMsg >= INSTR_COOLDOWN && midCal.message) {
        coach.lastInstrMsg = now;
        setOverlay(midCal.message, 'warning');
        speak(midCal.message);
      }
      hideConfRing();
      return;
    }

    const step   = coach.pose.steps[coach.stepIdx];
    const result = step.check(landmarks);

    updateConfRing(Math.round((coach.passCount / PASS_FRAMES) * 100), result.pass);

    if (result.pass) {
      if (++coach.passCount >= PASS_FRAMES) {
        coach.passCount  = 0;
        coach.advancing  = true;
        coach.stepResults.push({ label: step.label, score: result.score, pass: true });
        speak(step.confirmText, true);
        setOverlay(step.confirmText, 'success');
        hideConfRing();
        renderPoseSteps();

        const isLast = coach.stepIdx + 1 >= coach.pose.steps.length;
        setTimeout(() => {
          if (coach.state === 'stopped') return;
          if (isLast) {
            enterHold();
          } else {
            coach.stepIdx++;
            coach.advancing    = false;
            coach.lastInstrMsg = 0;
            speakStep();
            renderPoseSteps();
          }
        }, 2200);
      }
    } else {
      coach.passCount = 0;
      const now = Date.now();
      if (now - coach.lastInstrMsg >= INSTR_COOLDOWN) {
        coach.lastInstrMsg = now;
        const msg = result.note ? `${result.note} — ${step.corrective}` : (step.corrective || step.instruction);
        setOverlay(msg, 'warning');
        speak(msg);
      }
    }
    return;
  }

  // ── Holding phase ──
  if (s === 'holding') {
    // Every frame: re-verify the person is still holding the pose correctly
    if (landmarks) {
      // For plank poses: check they're still horizontal on the ground
      if (coach.pose.sideView) {
        const plankMsg = checkPlankPosition(landmarks);
        if (plankMsg) {
          coach.holdStart = Date.now(); // reset timer
          setOverlay('Pose broken — get back into plank!', 'warning');
          const now = Date.now();
          if (now - coach.lastInstrMsg >= INSTR_COOLDOWN) {
            coach.lastInstrMsg = now;
            speak('Pose broken. Get back into plank position.');
          }
          updateHoldRing(0);
          return;
        }
      }
      // Check all steps still passing
      const allPass = coach.pose.steps.every(step => {
        try { return step.check(landmarks).pass; } catch(e) { return false; }
      });
      if (!allPass) {
        coach.holdStart = Date.now(); // reset timer
        setOverlay("Keep holding — don't relax!", 'warning');
        const now = Date.now();
        if (now - coach.lastInstrMsg >= INSTR_COOLDOWN) {
          coach.lastInstrMsg = now;
          speak('Keep holding the pose.');
        }
        updateHoldRing(0);
        return;
      }
    }

    const elapsed   = Date.now() - coach.holdStart;
    const remaining = Math.max(0, Math.ceil((HOLD_MS - elapsed) / 1000));
    setOverlay(`Hold the pose… ${remaining}`, 'hold');
    updateHoldRing(elapsed);
    DOM.stepProgress.textContent = `Hold — ${remaining}s remaining`;

    if (elapsed >= HOLD_MS) {
      coach.state = 'complete';
      setUI('complete');
      speak('Excellent! You can relax now.', true);
      setOverlay('Excellent! Relax now. 🎉', 'success');
      hideHoldRing();
      emitFeedback(true);
    }
  }
}

function speakStep() {
  if (['stopped', 'complete'].includes(coach.state)) return;
  coach.state = 'coaching';
  const step = coach.pose.steps[coach.stepIdx];
  coach.lastInstrMsg = Date.now();
  setOverlay(step.instruction, 'info');
  speak(step.instruction);
  DOM.stepProgress.textContent = `Step ${coach.stepIdx + 1} of ${coach.pose.steps.length} — ${step.label}`;
  renderPoseCard(coach.pose);
  renderPoseSteps();
}

function enterHold() {
  coach.state     = 'holding';
  coach.holdStart = Date.now();
  speak('Great! Hold the pose for 3 seconds.', true);
  setOverlay('Hold the pose for 3 seconds…', 'hold');
  showHoldRing();
  hideConfRing();
}

function emitFeedback(completed) {
  while (coach.stepResults.length < coach.pose.steps.length) {
    const step = coach.pose.steps[coach.stepResults.length];
    coach.stepResults.push({ label: step.label, score: 0, pass: false });
  }
  const { html, accuracy } = generateFeedback(coach.pose.name, coach.stepResults, completed);
  DOM.feedbackArea.innerHTML = html;
  DOM.feedbackArea.scrollIntoView({ behavior: 'smooth', block: 'start' });
  DOM.accuracyBadge.textContent     = `Last: ${accuracy}%`;
  DOM.accuracyBadge.style.display   = 'inline-block';
}


// ═══════════════════════════════════════════════════════════════
//  UI HELPERS
// ═══════════════════════════════════════════════════════════════

// All DOM refs in one place
const DOM = {
  overlay:       document.getElementById('overlay'),
  feedbackArea:  document.getElementById('feedback-area'),
  accuracyBadge: document.getElementById('accuracy-badge'),
  stepProgress:  document.getElementById('step-progress'),
  btnStart:      document.getElementById('btn-start'),
  btnStop:       document.getElementById('btn-stop'),
  poseSelect:    document.getElementById('pose-select'),
  noCameraMsg:   document.getElementById('no-camera-msg'),
  noCameraText:  document.getElementById('no-camera-text'),
  video:         document.getElementById('webcam'),
  canvas:        document.getElementById('pose-canvas'),
  confWrap:      document.getElementById('confidence-wrap'),
  confRingFg:    document.getElementById('conf-ring-fg'),
  confPct:       document.getElementById('conf-pct'),
  holdWrap:      document.getElementById('hold-ring-wrap'),
  holdRingFg:    document.getElementById('hold-ring-fg'),
  holdCount:     document.getElementById('hold-count'),
  poseCardName:  document.getElementById('pose-card-name'),
  poseCardDesc:  document.getElementById('pose-card-desc'),
  poseCardSteps: document.getElementById('pose-card-steps'),
};

function setOverlay(text, type) {
  DOM.overlay.textContent = text || '';
  DOM.overlay.className   = type ? `ov-${type}` : '';
  DOM.overlay.style.opacity = text ? '1' : '0';
}

function setUI(state) {
  const running = ['calibrating', 'coaching', 'holding'].includes(state);
  DOM.btnStart.disabled   = running;
  DOM.btnStop.disabled    = !running;
  DOM.poseSelect.disabled = running;
  if (!running) DOM.stepProgress.textContent = '';
}

// Confidence ring — shows progress toward PASS_FRAMES for the current step
const CIRC_CONF = 2 * Math.PI * 30;
function updateConfRing(pct, passing) {
  DOM.confWrap.classList.add('visible');
  DOM.confRingFg.style.strokeDashoffset = CIRC_CONF * (1 - pct / 100);
  DOM.confRingFg.style.stroke = passing ? 'var(--accent)' : 'var(--warn)';
  DOM.confPct.textContent     = pct + '%';
  DOM.confPct.style.fill      = passing ? 'var(--accent)' : 'var(--warn)';
}
function hideConfRing() {
  DOM.confWrap.classList.remove('visible');
  DOM.confRingFg.style.strokeDashoffset = CIRC_CONF;
  DOM.confPct.textContent = '0%';
}

// Hold countdown ring
const CIRC_HOLD = 2 * Math.PI * 62;
function updateHoldRing(elapsed) {
  DOM.holdRingFg.style.strokeDashoffset = CIRC_HOLD * (1 - Math.min(1, elapsed / HOLD_MS));
  DOM.holdCount.textContent = Math.max(0, Math.ceil((HOLD_MS - elapsed) / 1000));
}
function showHoldRing() { DOM.holdWrap.classList.add('visible'); DOM.holdRingFg.style.strokeDashoffset = CIRC_HOLD; }
function hideHoldRing() { DOM.holdWrap.classList.remove('visible'); }

// Sidebar pose card
function renderPoseCard(pose) {
  DOM.poseCardName.textContent = pose.name;
  DOM.poseCardDesc.textContent = pose.desc;
  DOM.poseCardSteps.innerHTML  = pose.steps.map((s, i) => `
    <div class="pose-step-chip" id="step-chip-${i}">
      <span class="pose-step-num">${i + 1}</span>${s.label}
    </div>`).join('');
}

function renderPoseSteps() {
  if (!coach.pose) return;
  coach.pose.steps.forEach((_, i) => {
    const el = document.getElementById(`step-chip-${i}`);
    if (!el) return;
    el.className = 'pose-step-chip' + (i < coach.stepIdx ? ' done' : i === coach.stepIdx ? ' active' : '');
  });
}


// ═══════════════════════════════════════════════════════════════
//  MEDIAPIPE DRAW
// ═══════════════════════════════════════════════════════════════
function drawFrame(results) {
  const canvas = DOM.canvas;
  if (results.image) {
    const w = results.image.width  || results.image.videoWidth  || 1280;
    const h = results.image.height || results.image.videoHeight || 720;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  }

  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width, 0);
  ctx.scale(-1, 1);
  if (results.image) ctx.drawImage(results.image, 0, 0, canvas.width, canvas.height);

  if (results.poseLandmarks) {
    const vl = results.poseLandmarks.map(lm => vis(lm) ? lm : undefined);
    drawConnectors(ctx, vl, POSE_CONNECTIONS, { color: 'rgba(99,102,241,0.85)', lineWidth: 2.5 });
    drawLandmarks(ctx, vl, { color: '#6366f1', lineWidth: 1.5, radius: 4, fillColor: 'rgba(99,102,241,0.25)' });
  }
  ctx.restore();
}

function onResults(results) {
  try {
    drawFrame(results);
    if (coach.state === 'idle') return;
    const landmarks   = results.poseLandmarks || null;
    const isSide      = !!(coach.pose && coach.pose.sideView);
    const calibResult = (isSide && coach.state === 'calibrating')
      ? runSideCalibration(landmarks)
      : isSide
        ? runMidSideCalibration(landmarks)
        : runCalibration(landmarks);
    coachUpdate(landmarks, calibResult);
  } catch (err) {
    console.warn('[onResults error]', err);
    // Do NOT rethrow — letting it bubble kills the camera loop
  }
}


// ═══════════════════════════════════════════════════════════════
//  BOOT
// ═══════════════════════════════════════════════════════════════
window.addEventListener('DOMContentLoaded', () => {
  window.speechSynthesis.getVoices();
  window.speechSynthesis.onvoiceschanged = () => window.speechSynthesis.getVoices();

  // Populate pose card on load and on dropdown change
  renderPoseCard(POSES[DOM.poseSelect.value]);
  DOM.poseSelect.addEventListener('change', () => renderPoseCard(POSES[DOM.poseSelect.value]));

  DOM.btnStart.addEventListener('click', () => {
    const poseDef = POSES[DOM.poseSelect.value];
    if (!poseDef) return;
    DOM.feedbackArea.innerHTML = `<div id="feedback-empty"><span class="empty-icon">⏳</span><span>Session in progress…</span></div>`;
    DOM.accuracyBadge.style.display = 'none';
    coachStart(poseDef);
  });

  DOM.btnStop.addEventListener('click', coachStop);

  const poseMP = new Pose({
    locateFile: file => `https://cdn.jsdelivr.net/npm/@mediapipe/pose/${file}`,
  });
  poseMP.setOptions({
    modelComplexity: 0,
    smoothLandmarks: true,
    enableSegmentation: false,
    smoothSegmentation: false,
    minDetectionConfidence: 0.55,
    minTrackingConfidence: 0.55,
  });
  poseMP.onResults(onResults);

  let _lastFrameTime = Date.now();
  let _frameWatchdog = null;

  // Watchdog: if no frame processed for 4s, reload MediaPipe send loop
  function startFrameWatchdog() {
    clearInterval(_frameWatchdog);
    _frameWatchdog = setInterval(() => {
      if (Date.now() - _lastFrameTime > 4000) {
        console.warn('[watchdog] Frame stall detected — restarting send loop');
        _lastFrameTime = Date.now(); // prevent repeated triggers
        try { poseMP.send({ image: DOM.video }).catch(() => {}); } catch(e) {}
      }
    }, 2000);
  }

  const cam = new Camera(DOM.video, {
    onFrame: async () => {
      try {
        await poseMP.send({ image: DOM.video });
        _lastFrameTime = Date.now();
      } catch (err) {
        console.warn('[onFrame error]', err);
        // Swallow — camera loop must keep running
      }
    },
    width: 1280,
    height: 720,
  });

  cam.start()
    .then(() => {
      DOM.noCameraMsg.style.display = 'none';
      startFrameWatchdog();
      DOM.video.addEventListener('loadedmetadata', () => {
        DOM.canvas.width  = DOM.video.videoWidth  || 1280;
        DOM.canvas.height = DOM.video.videoHeight || 720;
      });
    })
    .catch(err => {
      DOM.noCameraMsg.classList.add('error');
      DOM.noCameraText.textContent = 'Camera access denied. Please allow camera permissions and try again.';
      console.error('Camera error:', err);
    });
});
