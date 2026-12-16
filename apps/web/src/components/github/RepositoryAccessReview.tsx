import { useEffect, useState } from "react";
import { getRepositoryReview, repositoryReviewUrl } from "../../services/GitHubService";

type Review = NonNullable<Awaited<ReturnType<typeof getRepositoryReview>>>;
type State = { status: "loading" | "expired" | "failed" } | { status: "ready"; review: Review };

export function RepositoryAccessReview({ owner, account }: { owner: string; account: string }) {
  const [state, setState] = useState<State>({ status: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    void getRepositoryReview(owner, signal).then(review => {
      if (!controller.signal.aborted) setState(review ? { status: "ready", review } : { status: "expired" });
    }).catch(() => {
      if (!controller.signal.aborted) setState({ status: "failed" });
    });
    return () => controller.abort();
  }, [owner]);

  return <main className="sign-in grid place-items-center overflow-y-auto p-6">
    <section className="w-full max-w-sm text-center break-words" aria-labelledby="repository-review-title">
      <h1 id="repository-review-title" className="sign-in__title">Connect GitHub repositories</h1>
      {state.status === "loading" && <p role="status">Checking repository access…</p>}
      {state.status === "ready" && <form method="post" action={repositoryReviewUrl}>
        <input type="hidden" name="key" value={state.review.key} />
        <p className="mb-6 text-sm leading-relaxed text-zinc-400">
          Allow LegionCode to read and write {state.review.privateAccess ? "public and private" : "public"} repositories
          as <strong className="text-white">@{state.review.login}</strong> for your account {account}?
        </p>
        <button className="sign-in__provider" name="choice" value="confirm">Connect and choose a repository</button>
        <button className="sign-in__provider mt-3" name="choice" value="cancel">Cancel</button>
      </form>}
      {(state.status === "expired" || state.status === "failed") && <>
        <p role="alert" className="mb-6 text-sm text-zinc-400">
          {state.status === "expired" ? "This request expired. Review repository access again in Settings → Git."
            : "We couldn’t load your GitHub account. Please try again."}
        </p>
        {state.status === "failed" && <button className="sign-in__provider" onClick={() => location.reload()}>Retry</button>}
        <a className="sign-in__provider mt-3" href={location.pathname}>Return to Web Agents</a>
      </>}
    </section>
  </main>;
}
