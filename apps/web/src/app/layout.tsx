import type { Metadata } from 'next';
import '@fontsource-variable/inter';
import '@fontsource-variable/space-grotesk';
import './globals.css';
import './plus2.css';
import { CubePreferenceSync } from '@/stores/cubePrefs';
import { IncomingChallengeBanner } from '@/components/IncomingChallengeBanner';



export const metadata: Metadata = {
  title: 'Plus2 · Speedcubing races',
  description: 'Turn a virtual 3×3 on your phone or keyboard. Practice, challenge a friend or race for a place on the leaderboard.',
};

// Apply the saved theme before paint to avoid a flash of the default theme.
const themeScript = `(function(){try{var t=localStorage.getItem('plus2-theme');if(t)document.documentElement.setAttribute('data-theme',t);}catch(e){}})();`;

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" data-theme="premium" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>
        <CubePreferenceSync />
        {children}
        <IncomingChallengeBanner />
      </body>
    </html>
  );
}
