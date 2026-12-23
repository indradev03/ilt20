import "./globals.css";

export const metadata = {
  title: "InningsCast",
  description:
    "ILT20 Season 5 next-innings run predictions, accuracy tracking and historical shot analysis",
};

// Applies the saved theme (lib/colorMode.js, key 'ilt20-theme') before the
// first paint, so a light-theme visit never flashes dark.
const NO_FLASH =
  "try{if(localStorage.getItem('ilt20-theme')==='light')document.documentElement.dataset.theme='light';}catch(e){}";

const FONTS =
  "https://fonts.googleapis.com/css2?family=Archivo:wght@400;500;600;700&family=Big+Shoulders+Display:wght@700;800;900&display=swap";

export default function RootLayout({ children }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: NO_FLASH }} />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin=""
        />
        <link rel="stylesheet" href={FONTS} />
      </head>
      <body>{children}</body>
    </html>
  );
}
