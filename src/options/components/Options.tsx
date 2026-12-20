import { Switch } from 'antd'
import React from 'react'
import { useDispatch, useSelector } from 'react-redux'

import { setBlockedSiteList, setWebsiteList, toggleSafeSearch, toggleSiteBlocking } from '../../popup/redux/actions/settings/index'
import { RootState } from '../../popup/redux/reducers'
import { SettingsState } from '../../popup/redux/reducers/settings'
import { blocksAfterAllowing, normalizeHostEntry } from '../../utils/allowlist'

import { SiteList } from './SiteList'
import { Wrap, Title, Section, SectionTitle, Sub, ToggleCard, ToggleRow, ToggleText, ToggleLabel, ToggleHint } from './styles'

export const Options: React.FC = () => {
  const dispatch = useDispatch()
  const { websites, blockedSites, siteBlocking, safeSearch } = useSelector<RootState>((state) => state.settings) as SettingsState

  const onAllowedAdd = (entry: string): void => {
    const blocked = blocksAfterAllowing(entry, blockedSites)
    if (blocked.length !== blockedSites.length) dispatch(setBlockedSiteList(blocked))
  }

  // Blocking a site you'd allowed drops that exact allow entry.
  const onBlockedAdd = (entry: string): void => {
    const allowed = websites.filter(site => normalizeHostEntry(site) !== entry)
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
        <SiteList sites={blockedSites} onChange={next => dispatch(setBlockedSiteList(next))} onAdd={onBlockedAdd} emptyNote="No blocked sites yet." />
      </Section>

      <Section>
        <SectionTitle>Allowed sites</SectionTitle>
        <Sub>
          NSFW Filter leaves these sites alone: it neither filters their images
          nor blocks them. A domain also covers its subdomains, so allowing
          example.com covers www.example.com. You can also allow the current
          site in one click from the toolbar popup.
        </Sub>
        <SiteList sites={websites} onChange={next => dispatch(setWebsiteList(next))} onAdd={onAllowedAdd} emptyNote="No allowed sites yet. Every site is filtered." />
      </Section>
    </Wrap>
  )
}
