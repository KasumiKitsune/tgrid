import React, { memo, useId, useMemo } from 'react';
import { ICON_REGISTRY, type IconName } from './icons.generated';

export interface TGridIconProps
  extends Omit<React.SVGProps<SVGSVGElement>, 'name' | 'width' | 'height' | 'children'> {
  name: IconName;
  size?: number | string;
}

export const TGridIcon: React.FC<TGridIconProps> = memo(function TGridIcon({
  name,
  size = 16,
  className,
  ...rest
}: TGridIconProps) {
  const rawUid = useId();
  const entry = ICON_REGISTRY[name];

  const innerHtml = useMemo(() => {
    if (!entry) return null;
    if (!entry.hasIds) return { __html: entry.body };
    const prefix = `tgi_${rawUid.replace(/[^a-zA-Z0-9_-]/g, '')}_`;
    return { __html: entry.body.replaceAll('{{ID}}', prefix) };
  }, [entry, rawUid]);

  if (!entry || !innerHtml) return null;

  const classes = className ? `tgi tgi-${name} ${className}` : `tgi tgi-${name}`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={entry.viewBox}
      width={size}
      height={size}
      fill={entry.fill}
      className={classes}
      aria-hidden={rest['aria-label'] ? undefined : true}
      {...rest}
      dangerouslySetInnerHTML={innerHtml}
    />
  );
});

export interface BrandLogoIconProps
  extends Omit<React.SVGProps<SVGSVGElement>, 'name' | 'width' | 'height' | 'children'> {
  size?: number;
}

export const BrandLogoIcon: React.FC<BrandLogoIconProps> = memo(function BrandLogoIcon({
  size = 20,
  className,
  ...rest
}: BrandLogoIconProps) {
  const classes = className ? `brand-icon ${className}` : 'brand-icon';
  return <TGridIcon name="brand-logo" size={size} className={classes} {...rest} />;
});

export interface BrandLockupIconProps
  extends Omit<React.SVGProps<SVGSVGElement>, 'name' | 'width' | 'height' | 'children'> {
  height?: number;
}

export const BrandLockupIcon: React.FC<BrandLockupIconProps> = memo(function BrandLockupIcon({
  height = 17,
  className,
  ...rest
}: BrandLockupIconProps) {
  const entry = ICON_REGISTRY['brand-lockup'];
  const innerHtml = useMemo(() => (entry ? { __html: entry.body } : null), [entry]);
  if (!entry || !innerHtml) return null;

  const width = Math.round(((height * 352.5) / 72) * 10) / 10;
  const classes = className
    ? `tgi tgi-brand-lockup brand-lockup-svg ${className}`
    : 'tgi tgi-brand-lockup brand-lockup-svg';

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={entry.viewBox}
      width={width}
      height={height}
      fill={entry.fill}
      className={classes}
      aria-hidden={rest['aria-label'] ? undefined : true}
      {...rest}
      dangerouslySetInnerHTML={innerHtml}
    />
  );
});
