import { Checkbox, Segmented, Slider, Switch } from 'antd'
import { Contrast, Droplet, EyeOff } from 'lucide-react'
import React from 'react'
import { useSelector, useDispatch } from 'react-redux'

import { setFilterStrictness } from '../../redux/actions/settings'
import { setFilterEffect, toggleEnabled, toggleLogging, toggleSiteBlocking } from '../../redux/actions/settings/index'
import { RootState } from '../../redux/reducers'
import { SettingsState } from '../../redux/reducers/settings'
import { StatisticsState } from '../../redux/reducers/statistics'

import { AllowSiteField } from './AllowSiteField'
import {
  Container,
  Stat,
  StatNumber,
  StatCaption,
  PowerRow,
  PowerText,
  PowerTitle,
  PowerHint,
  Card,
  Field,
  EffectField,
  FieldHead,
  FieldLabel,
  FieldValue,
  SliderEnds,
  ManageLink,
  AllowRow,
  AllowText,
  AllowHost
} from './styles'

export const Production: React.FC = () => {
  const dispatch = useDispatch()
  const { enabled, filterStrictness, filterEffect, logging, siteBlocking } = useSelector<RootState>((state) => state.settings) as SettingsState
  const { totalBlocked } = useSelector<RootState>((state) => state.statistics) as StatisticsState

  return (
    <Container>
      <Stat>
        <StatNumber>{totalBlocked.toLocaleString()}</StatNumber>
        <StatCaption>images blocked</StatCaption>
      </Stat>

      <PowerRow>
        <PowerText>
          <PowerTitle>Protection</PowerTitle>
          <PowerHint>{enabled ? 'On' : 'Paused'}</PowerHint>
        </PowerText>
        <Switch checked={enabled} onChange={() => dispatch(toggleEnabled())} />
      </PowerRow>

      <Card>
        <Field>
          <FieldHead>
            <FieldLabel>Filter strictness</FieldLabel>
            <FieldValue>{filterStrictness}</FieldValue>
          </FieldHead>
          <Slider
            min={1}
            max={100}
            value={filterStrictness}
            tooltip={{ open: false }}
            onChange={(value: number) => dispatch(setFilterStrictness(value))}
          />
          <SliderEnds>
            <span>Lenient</span>
            <span>Strict</span>
          </SliderEnds>
        </Field>

        <EffectField>
          <FieldLabel>Filter effect</FieldLabel>
          <Segmented<'blur' | 'grayscale' | 'hide'>
            block
            style={{ marginTop: 8 }}
            value={filterEffect}
            onChange={value => dispatch(setFilterEffect(value))}
            options={[
              { label: 'Blur', value: 'blur', icon: <Droplet size={14} /> },
              { label: 'Gray', value: 'grayscale', icon: <Contrast size={14} /> },
              { label: 'Hide', value: 'hide', icon: <EyeOff size={14} /> }
            ]}
          />
        </EffectField>

        <AllowSiteField />
        <AllowRow>
          <AllowText>
            <FieldLabel>Block adult sites</FieldLabel>
            <AllowHost>Built-in list of adult websites</AllowHost>
          </AllowText>
          <Switch checked={siteBlocking} onChange={() => dispatch(toggleSiteBlocking())} />
        </AllowRow>
        <ManageLink onClick={() => chrome.runtime.openOptionsPage()}>
          Manage sites and safe search
        </ManageLink>
      </Card>

      <Checkbox checked={logging} onChange={() => dispatch(toggleLogging())}>
        Show logs in browser console
      </Checkbox>
    </Container>
  )
}
