import { useLayoutEffect, useRef, useState } from "react";
import type { AppServerClient } from "@legioncode/sdk";
import { handoffStyles } from "./HandoffPreview.js";
import { readRepositoryText } from "../workspace/readRepositoryText.js";
import { RepositoryCommands } from "../workspace/RepositoryCommands.js";
import { readDevicePreferences } from "../settings/devicePreferences.js";

export type RepositoryReader = Pick<AppServerClient, "listRepositories" | "getRepositoryContents">
  & Partial<Pick<AppServerClient, "readHostedWorkspaceConfiguration">>;
type Repository = { name: string; owner: string; branch: string };

export function DraftRepositoryFile({ dialog = false, reader, workspaceId, remaining, disabled, onInsert }: {
  dialog?: boolean;
  reader: RepositoryReader;
  workspaceId: string;
  remaining: number;
  disabled: boolean;
  onInsert: (source: string) => void;
}) {
  const styles = handoffStyles(dialog);
  const [repositories, setRepositories] = useState<Repository[]>();
  const [{ repositoryScope, repositorySort, requireBranchChoice, cloudProjectFiles }] = useState(readDevicePreferences);
  const [selected, setSelected] = useState("");
  const [ref, setRef] = useState("");
  const [path, setPath] = useState("");
  const [pending, setPending] = useState(false);
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const [error, setError] = useState("");
  const repository = selected ? repositories?.[Number(selected)] : undefined;

  async function load() {
    setPending(true);
    setError("");
    try {
      const { repositories } = await reader.listRepositories({ type: repositoryScope, sort: repositorySort, perPage: 100 });
      if (!active.current) return;
      const choices = repositories.map((entry) => ({
        id: String(entry.id), name: entry.name, owner: entry.owner.login, branch: entry.default_branch,
      }));
      if (!choices.length) {
        setError("No repositories found. Check your Cloud repository filter and GitHub access.");
        return;
      }
      setRepositories(choices);
      if (cloudProjectFiles && reader.readHostedWorkspaceConfiguration) {
        try {
          const project = await reader.readHostedWorkspaceConfiguration({ workspaceId });
          if (!active.current) return;
          if (project.workspaceId !== workspaceId) throw new Error("Project changed");
          const index = choices.findIndex(choice => choice.owner === project.repository.owner &&
            choice.name === project.repository.name &&
            choice.id === project.repository.providerRepoId);
          if (index >= 0) {
            setRepositories(choices.map((choice, i) => i === index ? { ...choice, branch: project.selectedBranch } : choice));
            setSelected(String(index));
            if (!requireBranchChoice) setRef(project.selectedBranch);
          } else {
            setError("The current project is outside these results. Choose a repository or check your filter.");
          }
        } catch {
          setError("Couldn’t load the current project. Choose a repository manually.");
        }
      }
    } catch {
      setError("Could not load repositories. Check your GitHub connection.");
    } finally {
      setPending(false);
    }
  }

  async function insert() {
    const file = path.trim();
    const revision = ref.trim();
    if (!repository || !revision || !file || pending) return;
    setPending(true);
    setError("");
    try {
      const { owner, name: repo } = repository;
      const { text, sha } = await readRepositoryText(reader.getRepositoryContents, { owner, repo, ref: revision }, file);
      // Review or send can close the picker while GitHub is still reading.
      if (!active.current) return;
      const source = "\n\n" + owner + "/" + repo + "/" + file + " (" + revision + ", blob " + sha + ")\n" + text;
      if (source.length > remaining) {
        setError("This file exceeds the remaining request length. Paste a smaller excerpt.");
        return;
      }
      onInsert(source);
      setPath("");
    } catch {
      setError("Could not insert this file. Choose a small UTF-8 text file and check the path and revision.");
    } finally {
      setPending(false);
    }
  }

  return (
    <fieldset disabled={pending || disabled} className="grid min-w-0 gap-2">
      {!repositories?.length ? (
        <button type="button" className={styles.button + " justify-self-start"} onClick={() => void load()}>
          Add code from GitHub
        </button>
      ) : (
        <>
          <select className={styles.control + " min-w-0"} aria-label="Repository" value={selected}
            onChange={({ target }) => {
              setSelected(target.value);
              setRef(target.value && !requireBranchChoice ? repositories[Number(target.value)]?.branch ?? "" : "");
              setPath("");
              setError("");
            }}>
            <option value="">Choose a repository</option>
            {repositories.map(({ owner, name }, index) =>
              <option key={owner + "/" + name} value={index}>{owner}/{name}</option>)}
          </select>
          {repository && <>
            <input className={styles.control} aria-label="Branch or commit" placeholder="Branch or commit"
              value={ref} onChange={(event) => setRef(event.target.value)} />
            {ref.trim() && <RepositoryCommands key={JSON.stringify([selected, ref])}
              buttonClass={styles.button} read={reader.getRepositoryContents}
              source={{ owner: repository.owner, repo: repository.name, ref: ref.trim() }}
              insert={{ remaining, append: onInsert }} />}
            <input className={styles.control} aria-label="File path" placeholder="src/index.ts"
              value={path} onChange={(event) => setPath(event.target.value)} />
            <button type="button" className={styles.button + " justify-self-start"}
              disabled={!path.trim() || !ref.trim()} onClick={() => void insert()}>Insert into request</button>
            <p className={"text-xs " + styles.muted}>Review the inserted code and remove any secrets before sending.</p>
          </>}
        </>
      )}
      {pending && <p role="status">Reading from GitHub…</p>}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
