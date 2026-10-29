import { CommandIcon } from '@/lib/commands';

type IconProps = { size?: number; color?: string };

// All icons: 24×24 viewBox, 2px stroke, round caps/joins, line style.
const wrap = (size: number, color: string, children: React.ReactNode) => (
  <svg
    width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke={color} strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"
  >
    {children}
  </svg>
);

export function MoonIcon({ size = 24, color = '#16141c' }: IconProps) {
  return wrap(size, color, <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />);
}

export function PowerIcon({ size = 24, color = '#16141c' }: IconProps) {
  return wrap(size, color, <>
    <path d="M12 3v9" />
    <path d="M7.5 6.4a8 8 0 1 0 9 0" />
  </>);
}

export function BoltIcon({ size = 24, color = '#16141c' }: IconProps) {
  return wrap(size, color, <path d="M13 2 4 14h7l-1 8 9-12h-7z" />);
}

export function HomeIcon({ size = 24, color = '#16141c' }: IconProps) {
  return wrap(size, color, <>
    <path d="M3 11l9-7 9 7" />
    <path d="M5 10v10h14V10" />
    <path d="M9.5 20v-6h5v6" />
  </>);
}

export function SunIcon({ size = 24, color = '#16141c' }: IconProps) {
  return wrap(size, color, <>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4" />
  </>);
}

export function FilmIcon({ size = 24, color = '#16141c' }: IconProps) {
  return wrap(size, color, <>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M7 4v16M17 4v16M3 9h4M17 9h4M3 15h4M17 15h4" />
  </>);
}

const REGISTRY: Record<CommandIcon, (p: IconProps) => React.ReactElement> = {
  moon: MoonIcon,
  power: PowerIcon,
  bolt: BoltIcon,
  home: HomeIcon,
  sun: SunIcon,
  film: FilmIcon,
};

export function CommandGlyph({ icon, size = 24, color = '#16141c' }: IconProps & { icon: CommandIcon }) {
  const Cmp = REGISTRY[icon] ?? MoonIcon;
  return <Cmp size={size} color={color} />;
}
