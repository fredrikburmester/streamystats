import type React from "react";

interface CustomBarLabelProps {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  value?: string | number | boolean | null | undefined;
  fill?: string;
  fontSize?: number;
  offset?: number;
  containerWidth?: number;
  alwaysOutside?: boolean;
}

interface CustomValueLabelProps extends CustomBarLabelProps {
  isMax?: boolean;
}

// Minimum width for label to fit inside the bar
const MIN_WIDTH_FOR_INSIDE = 40;
const PADDING = 8;

export const CustomBarLabel: React.FC<CustomBarLabelProps> = ({
  x = 0,
  y = 0,
  width = 0,
  height = 0,
  value,
  fill = "#d6e3ff",
  fontSize = 12,
  offset = PADDING,
  containerWidth,
  alwaysOutside = false,
}) => {
  if (value === null || value === undefined || value === false) return null;
  const estimateWidth = (text: string) => text.length * fontSize * 0.6;
  const fixedMargin = 10;
  const maxWidth = (containerWidth ?? Number.POSITIVE_INFINITY) - fixedMargin;

  let displayValue = String(value);
  // Too long for the whole chart: shorten the name, never the value after it
  if (estimateWidth(displayValue) > maxWidth) {
    const [, name, suffix] = displayValue.match(/^(.*)( [-—] .*)$/) ?? [
      "",
      displayValue,
      "",
    ];
    const room = Math.floor(maxWidth / (fontSize * 0.6)) - suffix.length - 1;
    displayValue = `${name.slice(0, Math.max(room, 1))}…${suffix}`;
  }

  const labelWidth = estimateWidth(displayValue);
  const fitsInside = width >= 20 && labelWidth <= width - 2 * offset;
  const fitsOutside = x + width + offset + labelWidth <= maxWidth;
  // With no room beside the bar either, the label starts on it and runs past its end
  const startsOnBar = fitsInside || !fitsOutside;
  const labelX = startsOnBar ? fixedMargin : x + width + offset;
  const textAnchor = "start";
  const labelFill = startsOnBar ? "#fff" : fill;

  return (
    <text
      x={labelX}
      y={y + height / 2}
      fill={labelFill}
      fontSize={fontSize}
      dominantBaseline="middle"
      textAnchor={textAnchor}
      style={{ pointerEvents: "none", fontWeight: 500 }}
    >
      {displayValue}
    </text>
  );
};

export const CustomValueLabel: React.FC<CustomValueLabelProps> = ({
  x = 0,
  y = 0,
  width = 0,
  height = 0,
  value,
  fill = "#d6e3ff",
  fontSize = 12,
  isMax = false,
  offset = PADDING,
  containerWidth,
}) => {
  const extraOffset = 8;
  const rightMargin = 8;
  if (width < 0) return null;
  let labelX = x + width + offset + extraOffset;
  if (containerWidth) {
    labelX = Math.min(labelX, containerWidth - rightMargin);
  }
  const textAnchor = "start";
  return (
    <text
      x={labelX}
      y={y + height / 2}
      fill={fill}
      fontSize={fontSize}
      dominantBaseline="middle"
      textAnchor={textAnchor}
      style={{ pointerEvents: "none", fontWeight: 700 }}
    >
      {value}
    </text>
  );
};

export default CustomBarLabel;
