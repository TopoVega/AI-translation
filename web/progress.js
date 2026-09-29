"use strict";
/* 转写进度的算术，单独成模块是为了能被冒烟测试直接断言。
   这条链上有一条硬约束：进度数字不许说谎——锚点必须对应真实完成的阶段，
   失败不能报 100%，也不许用猜出来的速率把进度甩到真实前面。
   以前这些只能靠"跑一次真转写肉眼看曲线"，改一次就要重验一次。 */

const JOB_SEG_SEC = 180;

const PCT = {
  queued: 2,
  audio: 3, audioSpan: 9, audioExpectMs: 20000,   /* 提取音轨 3% → 12% */
  seg: 12, segEnd: 96,                            /* 分段转写 12% → 96% */
  segRateMsPerSec: 220,                           /* 仅作兜底估计，不是主要依据 */
};

/* 段内平滑只用「本任务已完成的段的真实墙钟耗时」。
   降频、换机器、音频更密都会让速率漂移几倍，只有本任务自己的实测跟得上。
   一段都没完成时没有可信估计，返回 0 表示"别做段内平滑"。 */
function segEstimateMs(job) {
  const times = (job.segTimes || []).filter(t => t > 0);
  if (times.length) return Math.max(1000, times.reduce((a, b) => a + b, 0) / times.length);
  return 0;
}

function jobPercent(job, now) {
  if (job.status === "done") return 100;
  if (job.status === "error") return job.percent;   /* 停在最后一个真实锚点，不谎报 */
  const t = now == null ? Date.now() : now;
  if (job.phase === "queued") return PCT.queued;
  if (job.phase === "audio") {
    const el = t - (job.phaseStartedAt || t);
    return Math.floor(PCT.audio + PCT.audioSpan * Math.min(0.92, el / PCT.audioExpectMs));
  }
  if (job.phase === "segment" && job.total > 0) {
    const est = segEstimateMs(job);
    const within = (est && job.segStartedAt)
      ? Math.min(0.92, (t - job.segStartedAt) / est) : 0;
    const prog = Math.min(0.999, (job.done + within) / job.total);
    return PCT.seg + Math.floor((PCT.segEnd - PCT.seg) * prog);
  }
  return job.percent;
}

/* 第一段没有任何实测值，进度条会停着不动几分钟——那就让文案自己说话。
   三端显示的都是 stage 字段，所以在这里补就够了，不用改任何界面。 */
function liveStage(job, now) {
  if (!job || job.phase !== "segment" || !job.segStartedAt || !job.total) return job.stage;
  const t = now == null ? Date.now() : now;
  const mmss = ms => {
    const s = Math.max(0, Math.round(ms / 1000));
    return s >= 60 ? Math.floor(s / 60) + " 分 " + String(s % 60).padStart(2, "0") + " 秒" : s + " 秒";
  };
  let tail = "本段已 " + mmss(t - job.segStartedAt);
  const est = segEstimateMs(job);
  if (est) tail += "，按本任务实测约需 " + mmss(est);
  return `${job.stage}（${tail}）`;
}

module.exports = { PCT, JOB_SEG_SEC, segEstimateMs, jobPercent, liveStage };
