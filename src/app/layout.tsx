import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

// Schermata di avvio dell'app su iPhone: una per ogni misura di schermo
// (larghezza, altezza, densità). Le immagini sono in public/splash.
const SCHERMI = [
  [440, 956, 3], [430, 932, 3], [428, 926, 3], [420, 912, 3], [414, 896, 3], [414, 896, 2],
  [402, 874, 3], [393, 852, 3], [390, 844, 3], [375, 812, 3], [414, 736, 3], [375, 667, 2],
];

export const metadata: Metadata = {
  title: "PIANO B — Gestionale",
  description: "Gestionale magazzino, inventario e scansione bolle per PIANO B.",
  applicationName: "PIANO B",
  appleWebApp: {
    capable: true,
    title: "PIANO B",
    statusBarStyle: "default",
    startupImage: SCHERMI.map(([w, h, r]) => ({
      url: `/splash/${w}x${h}@${r}.png`,
      media: `(device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${r}) and (orientation: portrait)`,
    })),
  },
  // Next scrive solo "mobile-web-app-capable"; gli iPhone meno recenti vogliono questo.
  other: { "apple-mobile-web-app-capable": "yes" },
  // niente numeri (codici, quantità) trasformati in link telefonici
  formatDetection: { telephone: false, date: false, address: false, email: false },
};

export const viewport: Viewport = {
  themeColor: "#fbfbfd",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  // usa tutto lo schermo: i margini di notch e barra Home li gestisce la grafica
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="it" className={inter.variable}>
      <body>{children}</body>
    </html>
  );
}
