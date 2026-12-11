type WoodLogsIconProps = {
  size?: number;
  strokeWidth?: number;
};

const WoodLogsIcon = ({ size = 24, strokeWidth = 0.5 }: WoodLogsIconProps) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
    focusable="false"
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={strokeWidth}
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M7.75 7H16.5a3 3 0 0 1 0 6H7.75" />
    <circle cx="7.75" cy="10" r="3" />
    <circle cx="7.75" cy="10" r="1.45" />
    <path d="M7.75 10h.01" />
    <path d="M10.75 9.8h1.5" />
    <path d="M10.4 11.5h3.1" />
    <path d="M15.4 10.2h.9" />
    <path d="M16.1 11.7h.8" />
    <path d="M17.4 8.7h1.6" />
    <path d="M17.9 10.7h1.5" />
    <path d="M4.5 13h14.5a3 3 0 0 1 0 6H4.5" />
    <circle cx="4.5" cy="16" r="3" />
    <circle cx="4.5" cy="16" r="1.45" />
    <path d="M4.5 16h.01" />
    <circle cx="11" cy="16" r="3" />
    <circle cx="11" cy="16" r="1.45" />
    <path d="M11 16h.01" />
    <path d="M13.8 14.8h1.7" />
    <path d="M13.6 17.5h1.5" />
    <path d="M16.6 15.5h1" />
    <path d="M16 17h2.3" />
    <path d="M19.8 15h1.7" />
    <path d="M19.8 17h1.8" />
  </svg>
);

export default WoodLogsIcon;
