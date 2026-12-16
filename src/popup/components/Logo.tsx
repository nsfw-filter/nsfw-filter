import React from 'react'
import styled from 'styled-components'

// lucide "funnel" on the same light tile as the toolbar icon. Fixed colors, not
// theme tokens: the tile reads on both the light and dark popup, like the icon.
const PATH =
  'M10 20a1 1 0 0 0 .553.895l2 1A1 1 0 0 0 14 21v-7a2 2 0 0 1 .517-1.341L21.74 4.67A1 1 0 0 0 21 3H3a1 1 0 0 0-.742 1.67l7.225 7.989A2 2 0 0 1 10 14z'

const Svg = styled.svg`
  display: block;
  flex: none;
`

export const Logo: React.FC<{ size?: number }> = ({ size = 20 }) => (
  <Svg width={size} height={size} viewBox="0 0 24 24" role="img" aria-label="NSFW Filter">
    <rect x=".5" y=".5" width="23" height="23" rx="5.2" fill="#e3f3f6" stroke="#a9d0d9" />
    <path
      d={PATH}
      transform="translate(12 12) scale(0.62) translate(-12 -12.5)"
      fill="none"
      stroke="#0c5a6f"
      strokeWidth={3.06}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </Svg>
)
