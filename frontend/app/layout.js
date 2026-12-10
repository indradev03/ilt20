import './globals.css';

export const metadata = {
  title: 'ILT20 Analytics — Score Prediction & Wagon Wheel',
  description: 'ILT20 Season 5 individual batting score prediction and historical wagon wheel analysis',
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
