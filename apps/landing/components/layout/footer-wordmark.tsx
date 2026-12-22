"use client";

export default function FooterWordmark() {
  return (
    <svg
      viewBox="0 0 1320 272"
      className="group block w-full select-none"
      aria-hidden="true"
      onPointerMove={(event) => {
        if (
          event.pointerType !== "mouse" ||
          window.matchMedia("(prefers-reduced-motion: reduce)").matches
        )
          return;
        const { left, width } = event.currentTarget.getBoundingClientRect();
        // Match the angle of the engraved lines while the pointer crosses the wordmark.
        const cut = ((event.clientX - left) / width) * 100;
        event.currentTarget.style.setProperty("--cut-top", `${cut + 3.5}%`);
        event.currentTarget.style.setProperty("--cut-bottom", `${cut - 3.5}%`);
      }}
      onPointerLeave={({ currentTarget }) => {
        currentTarget.style.removeProperty("--cut-top");
        currentTarget.style.removeProperty("--cut-bottom");
      }}
    >
      <defs>
        <text
          id="footer-type"
          x="-17"
          y="206"
          fontSize="264"
          fontWeight="560"
          letterSpacing="-0.055em"
          textLength="1330"
          lengthAdjust="spacingAndGlyphs"
        >
          LegionCode
        </text>
        <pattern
          id="slash-engraving"
          patternUnits="userSpaceOnUse"
          width="5"
          height="5"
          patternTransform="skewX(-19)"
        >
          <rect width="5" height="5" fill="#64646e" />
          <path d="M1 0V5" stroke="#b6b6c0" strokeWidth="1.5" />
        </pattern>
      </defs>
      <use href="#footer-type" fill="url(#slash-engraving)" />
      <use
        href="#footer-type"
        fill="#f4f4f5"
        className="motion-safe:transition-[clip-path] motion-safe:duration-500 motion-safe:group-hover:duration-100"
        style={{
          clipPath:
            "polygon(0 0, var(--cut-top, 55.75%) 0, var(--cut-bottom, 55.75%) 100%, 0 100%)",
        }}
      />
    </svg>
  );
}
