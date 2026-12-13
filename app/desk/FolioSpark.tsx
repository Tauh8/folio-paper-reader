import { useId } from "react";

export default function FolioSpark() {
  const gradient = useId();
  return (
    <svg
      className="folio-spark"
      aria-hidden="true"
      viewBox="0 0 24 24"
      stroke="none"
    >
      <defs>
        <linearGradient id={gradient} x1="0%" x2="85%" y1="0%" y2="100%">
          <stop stopColor="#26bda5" />
          <stop offset=".52" stopColor="#437fff" />
          <stop offset="1" stopColor="#9b60ef" />
        </linearGradient>
      </defs>
      <path
        fill={`url(#${gradient})`}
        d="M11.36 1.24a.65.65 0 0 1 1.28 0c1 6.43 3.69 9.12 10.12 10.12a.65.65 0 0 1 0 1.28c-6.43 1-9.12 3.69-10.12 10.12a.65.65 0 0 1-1.28 0c-1-6.43-3.69-9.12-10.12-10.12a.65.65 0 0 1 0-1.28c6.43-1 9.12-3.69 10.12-10.12Z"
      />
    </svg>
  );
}
