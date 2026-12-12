import type { ComponentProps } from "react";

// The offline client serves original images directly from the bundle.
export default function Image(
  props: ComponentProps<"img"> & { unoptimized?: boolean },
) {
  const { alt, ...image } = props;
  delete image.unoptimized;
  // eslint-disable-next-line @next/next/no-img-element
  return <img alt={alt ?? ""} {...image} />;
}
