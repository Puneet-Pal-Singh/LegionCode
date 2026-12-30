// The landscape lives inside the Cloud illustration, behind the browser window.
export default function CloudLandscape() {
  return (
    <svg
      aria-hidden="true"
      className="absolute inset-0 h-full w-full"
      viewBox="0 0 720 500"
      preserveAspectRatio="xMidYMin slice"
    >
      <defs>
        <filter id="paper" x="0" y="0" width="100%" height="100%">
          <feTurbulence
            type="fractalNoise"
            baseFrequency=".53"
            numOctaves="2"
            stitchTiles="stitch"
          />
        </filter>
        <pattern
          id="grain"
          width="128"
          height="128"
          patternUnits="userSpaceOnUse"
        >
          <rect width="128" height="128" filter="url(#paper)" />
        </pattern>
        <linearGradient id="sky" x2="0" y2=".42">
          <stop stopColor="var(--sky)" />
          <stop offset="1" stopColor="var(--horizon)" />
        </linearGradient>
        <radialGradient id="sunlight">
          <stop stopColor="#ffdfa3" stopOpacity=".9" />
          <stop offset="1" stopColor="#ffdfa3" stopOpacity="0" />
        </radialGradient>
        <path
          id="fir"
          d="M0 0l-5 14 3-1-6 12 5-2-8 14 8-3-10 16h26L4 34l7 3-8-14 6 2-7-13 4 2Z"
        />
      </defs>
      <path fill="url(#sky)" d="M0 0h720v500H0z" />
      <g className="cloud-sun">
        <circle fill="url(#sunlight)" cx="502" cy="68" r="135" />
        <circle fill="#fff5dc" cx="502" cy="68" r="32" />
      </g>
      <g className="cloud-night" fill="#fff8df">
        {Array.from({ length: 75 }, (_, i) => (
          <circle
            key={i}
            cx={(i * 263) % 720}
            cy={(i * i * 23) % 139}
            r={i % 5 === 0 ? 1.15 : 0.65}
          />
        ))}
        <path d="M500 37a23 23 0 1 0 28 30 25 25 0 0 1-28-30Z" />
      </g>
      <path
        className="cloud-wisps"
        fill="var(--mist)"
        d="M0 60q52-30 86 8 20-1 33 16 50-11 62 19l120 6H0zm720 11q-26-14-46 4-35-5-47 16l-96 6h189zM0 128h539l-104-6q-18-11-33-5-22-13-27-3l-45 4H0z"
      />
      <g className="cloud-peaks">
        <path
          fill="var(--rock)"
          d="M0 135l68 34 64-20 20 3 91-55 30 6 36-15 39 21 14-7 89 55 116 21 101-55 52 16v370H0Z"
        />
        <path
          fill="var(--snow)"
          d="M168 142l75-45 30 6 36-15 39 21 14-7 56 35-49-21-4 11-26-13 12 18-38-18-12-14-63 29 13-20Z"
        />
      </g>
      <path
        fill="var(--ridge)"
        d="M0 107l40 12 16 14 27 5 40 30 36 5 8 10 121 24 50-10 139-13 91-34 26-1 126-48v399H0Z"
      />
      <path
        fill="var(--valley)"
        d="M0 185l50-10 102 33 157 35 198-38 83-21 80-42 50-8v366H0Z"
      />
      <path fill="var(--forest)" d="M0 192l173 120 379-42 168-100v330H0Z" />
      {Array.from({ length: 83 }, (_, i) => {
        const x = i * 9;
        const y = 170 + Math.min(x, 720 - x) * 0.6 + Math.sin(i * 22) * 16;
        return (
          <use
            key={i}
            href="#fir"
            transform={`translate(${x} ${y}) scale(${1 + Math.cos(i * 53) * 0.35})`}
            fill="var(--forest)"
          />
        );
      })}
      <path d="M0 0h720v500H0z" fill="url(#grain)" opacity=".18" />
    </svg>
  );
}
