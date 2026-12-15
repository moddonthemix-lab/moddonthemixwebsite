// Playback-only bounded clock correction; no transport mutation.
export function clockRatio(previous,queued,target,seconds){
 const desired=1+Math.max(-0.001,Math.min(0.001,(queued-target)/target*0.002));
 return previous+(desired-previous)*(1-Math.exp(-seconds/3));
}
