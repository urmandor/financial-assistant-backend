var SUBREQUEST_CAP = 45;
export class RequestBudget {
  constructor(cap = SUBREQUEST_CAP, private readonly modelCap = Infinity) {
    this.cap = cap;
  }
  cap;
    count = 0;
  breakdown: Record<string, number> = {};
  hit(label2) {
    if (label2 === "gemini" && (this.breakdown.gemini ?? 0) >= this.modelCap) {
      throw new Error("Chat model attempt limit reached");
    }
    this.count++;
    this.breakdown[label2] = (this.breakdown[label2] ?? 0) + 1;
  }
  get remaining() {
    return this.cap - this.count;
  }
  /** One JSON-able line for `wrangler tail`. */
  usage(extra = {}) {
    return { total: this.count, cap: this.cap, breakdown: this.breakdown, ...extra };
  }
};
function labelForUrl(url) {
  const m = /\/rest\/v1\/([A-Za-z0-9_]+)/.exec(url);
  return m ? `supabase:${m[1]}` : "supabase:other";
}
export function countingFetch(budget) {
  return ((input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    budget.hit(labelForUrl(url));
    return fetch(input, init);
  });
}
export function isSubrequestError(err) {
  const text5 = err instanceof Error ? err.message : typeof err === "string" ? err : JSON.stringify(err ?? "");
  return /too many subrequests/i.test(text5);
}
