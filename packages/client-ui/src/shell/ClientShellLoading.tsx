export function ClientShellLoading({ label }: { label: string }) {
  return (
    <div className="lc-client-screen">
      <div role="status" aria-label={label} className="lc-client-status">
        <span>{label}</span>
      </div>
    </div>
  );
}
