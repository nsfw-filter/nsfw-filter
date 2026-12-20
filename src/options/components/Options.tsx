import { Switch } from 'antd'
import React from 'react'
import { useDispatch, useSelector } from 'react-redux'

import { setBlockedSiteList, setWebsiteList, toggleSafeSearch, toggleSiteBlocking } from '../../popup/redux/actions/settings/index'
import { RootState } from '../../popup/redux/reducers'
import { SettingsState } from '../../popup/redux/reducers/settings'
import { isHostAllowed, normalizeHostEntry } from '../../utils/allowlist'

import { SiteList } from './SiteList'
import { Wrap, Title, Section, SectionTitle, Sub, ToggleCard, ToggleRow, ToggleText, ToggleLabel, ToggleHint } from './styles'

export const Options: React.FC = () => {
  const dispatch = useDispatch()
  const { websites, blockedSites, siteBlocking, safeSearch } = useSelector<RootState>((state) => state.settings) as SettingsState

  // A hand-blocked site outranks the allowlist, so allowing a site has to drop
  // every blocked entry that covers it, or the allow would do nothing.
  const setAllowed = (next: string[]): void => {
    const added = next.filter(site => !websites.includes(site))
    dispatch(setWebsiteList(next))
    const blocked = blockedSites.filter(entry => !added.some(site => isHostAllowed(site, [entry])))
    if (blocked.length !== blockedSites.length) dispatch(setBlockedSiteList(blocked))
  }

  const setBlocked = (next: string[]): void => {
    const added = next.filter(site => !blockedSites.includes(site))
    dispatch(setBlockedSiteList(next))
    const allowed = websites.filter(site => !added.some(entry => normalizeHostEntry(entry) === normalizeHostEntry(site)))
    if (allowed.length !== websites.length) dispatch(setWebsiteList(allowed))
  }

  return (
    <Wrap>
      <Title>NSFW Filter settings</Title>

      <Section>
        <SectionTitle>Site blocking</SectionTitle>
        <ToggleCard>
          <ToggleRow>
            <ToggleText>
              <ToggleLabel>Block adult sites</ToggleLabel>
              <ToggleHint>Sends sites on the built-in list of adult websites to a block page.</ToggleHint>
            </ToggleText>
            <Switch checked={siteBlocking} onChange={() => dispatch(toggleSiteBlocking())} />
          </ToggleRow>
          <ToggleRow>
            <ToggleText>
              <ToggleLabel>Safe search</ToggleLabel>
              <ToggleHint>Turns on SafeSearch in Google, Bing, DuckDuckGo and Brave Search, and Restricted Mode on YouTube.</ToggleHint>
            </ToggleText>
            <Switch checked={safeSearch} onChange={() => dispatch(toggleSafeSearch())} />
          </ToggleRow>
        </ToggleCard>
      </Section>

      <Section>
        <SectionTitle>Blocked sites</SectionTitle>
        <Sub>
          Sites you block yourself, on top of the built-in list. A domain also
          covers its subdomains.
        </Sub>
        <SiteList sites={blockedSites} onChange={setBlocked} emptyNote="No blocked sites yet." />
      </Section>

      <Section>
        <SectionTitle>Allowed sites</SectionTitle>
        <Sub>
          NSFW Filter leaves these sites alone: it neither filters their images
          nor blocks them. A domain also covers its subdomains, so allowing
          example.com covers www.example.com. You can also allow the current
          site in one click from the toolbar popup.
        </Sub>
        <SiteList sites={websites} onChange={setAllowed} emptyNote="No allowed sites yet. Every site is filtered." />
      </Section>
    </Wrap>
  )
}
