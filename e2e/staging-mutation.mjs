// A GAS busy response is returned only before the script lock is acquired and
// before a staging write. Never replay a request with an unknown outcome.
export function createBusyRetry({delay=ms=>new Promise(r=>setTimeout(r,ms)),onBusy=()=>{},pauseMs=450}={}) {
  let budget=1;
  return async (send, body, operation, step) => {
    const first=await send(body);
    if (first?.ok!==false||first.error!=='busy'||budget===0) return first;
    budget--;
    onBusy(operation,step);
    await delay(pauseMs);
    return send(body);
  };
}
