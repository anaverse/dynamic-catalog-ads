export const metadata = { title: "Catalog ads pipeline" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "ui-monospace, Menlo, monospace", margin: 0, padding: "2rem" }}>{children}</body>
    </html>
  );
}
