import { ConfigProvider, theme as antdTheme } from 'antd'
import React from 'react'
import { useSelector } from 'react-redux'
import { ThemeProvider, createGlobalStyle } from 'styled-components'

import { RootState } from '../redux/reducers'

// Paint the popup chrome itself (the window can be taller than the content) so
// dark mode never leaks the default white page.
const GlobalStyle = createGlobalStyle`
  /* The popup is a fixed 320px column whose rows are width:100% + padding.
     Without border-box the padding adds outside the 320px, so every padded
     row spills past the edge and Chrome grows the popup window to ~800px,
     clipping the content. */
  *, *::before, *::after {
    box-sizing: border-box;
  }
  html, body, #popup {
    background-color: ${props => props.theme.bg.primary};
    color: ${props => props.theme.text.primary};
    margin: 0;
  }
  /* The popup content is tuned to fit under Chrome's ~600px popup cap, so this
     scrollbar normally never appears. It's a fallback for when it does (long
     locale, large default font): Chrome's default is a chunky grey gutter, so
     replace it with a thin, rounded, floating thumb (transparent track; the 3px
     transparent border + background-clip leaves a ~4px visible thumb). */
  html {
    scrollbar-width: thin;
    scrollbar-color: ${props => props.theme.scrollbar.thumb} transparent;
  }
  ::-webkit-scrollbar {
    width: 10px;
  }
  ::-webkit-scrollbar-track {
    background: transparent;
  }
  ::-webkit-scrollbar-thumb {
    background-color: ${props => props.theme.scrollbar.thumb};
    border-radius: 999px;
    border: 3px solid transparent;
    background-clip: padding-box;
  }
  /* antd's handleBg is shared by both states, so only the checked handle,
     which sits on the accent, takes the on-accent color. */
  .ant-switch.ant-switch-checked .ant-switch-handle::before {
    background-color: ${props => props.theme.onAccent};
  }
  ::-webkit-scrollbar-thumb:hover {
    background-color: ${props => props.theme.scrollbar.thumbHover};
  }
`

const LIGHT_ACCENT_HOVER = '#164552'

const light = {
  bg: {
    primary: '#ffffff',
    surface: '#f4f5f3'
  },
  text: {
    primary: '#1a1d1f',
    secondary: '#687074'
  },
  accent: '#1f5a6b',
  onAccent: '#ffffff',
  border: '#e5e8e6',
  // Card and divider borders are meant to recede; an unchecked checkbox drawn
  // with them disappears, so empty controls get a stronger outline.
  controlBorder: '#9fa7a9',
  // antd's default rail is a near-transparent fill that vanishes on the card.
  sliderRail: '#d8dcdb',
  scrollbar: {
    thumb: '#d1d6d5',
    thumbHover: '#b4bcbb'
  },
  // The card surface is already near-white, so the default near-white track
  // vanishes into it. Sink the track a few shades and keep the selected thumb
  // pure white so the group reads as a distinct control.
  segmented: {
    track: '#e2e6e5',
    thumb: '#ffffff'
  }
}

const dark = {
  bg: {
    primary: '#1e262c',
    surface: '#232d35'
  },
  text: {
    primary: '#ffffff',
    secondary: '#9aa4b2'
  },
  // Lighter petrol so the accent keeps contrast on the dark background.
  accent: '#7db9c9',
  // White on the light dark-mode accent is ~2:1; content drawn on it goes dark.
  onAccent: '#10262d',
  border: '#2c3742',
  controlBorder: '#6b7886',
  sliderRail: '#3a4651',
  scrollbar: {
    thumb: '#3a4651',
    thumbHover: '#4a5765'
  },
  segmented: {
    track: '#19222a',
    thumb: '#323f4a'
  }
}

export const Theme: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const darkTheme = useSelector<RootState>(state => state.appearance.darkTheme)
  const theme = darkTheme === true ? dark : light

  return (
    <ConfigProvider
      theme={{
        algorithm: darkTheme === true ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
        token: {
          colorPrimary: theme.accent,
          colorTextLightSolid: theme.onAccent,
          // antd derives a lighter hover from colorPrimary, which washes out the
          // petrol; the brand hover is a shade darker.
          ...(darkTheme === true
            ? {}
            : { colorPrimaryHover: LIGHT_ACCENT_HOVER, colorPrimaryActive: LIGHT_ACCENT_HOVER }),
          colorBgContainer: theme.bg.primary,
          colorBgElevated: theme.bg.surface,
          colorBorder: theme.border,
          colorText: theme.text.primary,
          colorTextQuaternary: theme.text.secondary,
          borderRadius: 8,
          fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"
        },
        components: {
          // antd tints the filled track with a pale accent; use the accent itself.
          Slider: {
            railBg: theme.sliderRail,
            railHoverBg: theme.sliderRail,
            trackBg: theme.accent,
            trackHoverBg: theme.accent,
            handleColor: theme.accent,
            handleActiveColor: theme.accent,
            handleActiveOutlineColor: `${theme.accent}33`
          },
          Checkbox: {
            colorBorder: theme.controlBorder,
            // The checkmark is drawn with colorWhite, not colorTextLightSolid.
            colorWhite: theme.onAccent
          },
          Segmented: {
            // Inset the thumb from the track edge; the inter-item gap lives in
            // Production/styles (EffectField).
            trackPadding: 4,
            trackBg: theme.segmented.track,
            itemSelectedBg: theme.segmented.thumb
          }
        }
      }}
    >
      <ThemeProvider theme={theme}>
        <GlobalStyle />
        {children}
      </ThemeProvider>
    </ConfigProvider>
  )
}
