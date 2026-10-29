import { Bricolage_Grotesque, Onest } from 'next/font/google';
import { GeistMono } from 'geist/font/mono';
import Providers from './Providers';

// Bricolage for headings and big values, Onest for the UI, Geist Mono for
// anything the hardware reports (times, readings, IDs).
const bricolage = Bricolage_Grotesque({
  subsets: ['latin'],
  variable: '--font-bricolage',
  display: 'swap',
  weight: ['500', '600'],
  preload: false,
});

const onest = Onest({
  subsets: ['latin'],
  variable: '--font-onest',
  display: 'swap',
  weight: ['400', '500', '600'],
  preload: false,
});

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${bricolage.variable} ${onest.variable} ${GeistMono.variable}`}>
      <head>
        <title>Nexora</title>
        <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" />
        <link rel="icon" href="/favicon.png" type="image/png" />
        <link rel="apple-touch-icon" href="/logo/nexora-icon-180.png" />
      </head>
      <body>
        <Providers>
          {children}
        </Providers>
      </body>
    </html>
  );
}
