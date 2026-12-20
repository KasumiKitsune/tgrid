import React from 'react';
import {
  BrandLockupIcon,
  BrandLogoIcon,
  ICON_NAMES,
  TGridIcon,
  type IconName
} from '@tgrid/icons';

export { BrandLockupIcon, BrandLogoIcon, ICON_NAMES, TGridIcon, type IconName };

export const ChevronIcon: React.FC<{ size?: number; className?: string }> = ({
  size = 11,
  className
}) => (
  <TGridIcon
    name="chevron"
    size={size}
    className={className ? `ui-icon chev ${className}` : 'ui-icon chev'}
  />
);

export const CloseIcon: React.FC<{ size?: number; className?: string }> = ({
  size = 12,
  className
}) => (
  <TGridIcon
    name="close"
    size={size}
    className={className ? `ui-icon ${className}` : 'ui-icon'}
  />
);

export const ShortcutsIcon: React.FC<{ size?: number; className?: string }> = ({
  size = 16,
  className
}) => (
  <TGridIcon
    name="shortcuts"
    size={size}
    className={className ? `ui-icon ${className}` : 'ui-icon'}
  />
);

export const SubmenuChevronIcon: React.FC<{ size?: number; className?: string }> = ({
  size = 12,
  className
}) => (
  <TGridIcon
    name="submenuChevron"
    size={size}
    className={className ? `ui-icon ${className}` : 'ui-icon'}
  />
);

export const InfoIcon: React.FC<{ size?: number; className?: string }> = ({
  size = 16,
  className
}) => (
  <TGridIcon
    name="info"
    size={size}
    className={className ? `ui-icon ${className}` : 'ui-icon'}
  />
);

export const ExternalLinkIcon: React.FC<{ size?: number; className?: string }> = ({
  size = 12,
  className
}) => (
  <TGridIcon
    name="externalLink"
    size={size}
    className={className ? `ui-icon ${className}` : 'ui-icon'}
  />
);

export const FileRepairIcon: React.FC<{ size?: number; className?: string }> = ({
  size = 14,
  className
}) => (
  <TGridIcon
    name="fileRepair"
    size={size}
    className={className ? `ui-icon ${className}` : 'ui-icon'}
  />
);

export const ShieldBackupIcon: React.FC<{ size?: number; className?: string }> = ({
  size = 14,
  className
}) => (
  <TGridIcon
    name="shieldBackup"
    size={size}
    className={className ? `ui-icon ${className}` : 'ui-icon'}
  />
);

export const CodeDiffIcon: React.FC<{ size?: number; className?: string }> = ({
  size = 14,
  className
}) => (
  <TGridIcon
    name="codeDiff"
    size={size}
    className={className ? `ui-icon ${className}` : 'ui-icon'}
  />
);

export const EncodingCharsetIcon: React.FC<{ size?: number; className?: string }> = ({
  size = 14,
  className
}) => (
  <TGridIcon
    name="encodingCharset"
    size={size}
    className={className ? `ui-icon ${className}` : 'ui-icon'}
  />
);

export const UiIcon: React.FC<{ name: IconName; size?: number; className?: string }> = ({
  name,
  size = 14,
  className
}) => (
  <TGridIcon
    name={name}
    size={size}
    className={className ? `ui-icon ${className}` : 'ui-icon'}
  />
);
