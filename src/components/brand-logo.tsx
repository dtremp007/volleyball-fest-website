// Right-sized WebP variants of /icon-no-bg-512.png, which stays as the fallback
// (PDF and canvas exports still use it directly).
export function BrandLogo({
  size,
  alt,
  className,
}: {
  size: number;
  alt: string;
  className?: string;
}) {
  return (
    <picture className="block">
      <source
        type="image/webp"
        srcSet="/icon-no-bg-80.webp 80w, /icon-no-bg-128.webp 128w, /icon-no-bg-384.webp 384w"
        sizes={`${size}px`}
      />
      <img
        src="/icon-no-bg-512.png"
        alt={alt}
        width={size}
        height={size}
        decoding="async"
        className={className}
      />
    </picture>
  );
}
