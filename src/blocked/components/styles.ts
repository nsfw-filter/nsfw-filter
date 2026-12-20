import styled from 'styled-components'

export const Wrap = styled.main`
  align-items: center;
  display: flex;
  flex-direction: column;
  margin: 0 auto;
  max-width: 480px;
  min-height: 100vh;
  justify-content: center;
  padding: 48px 24px;
  text-align: center;
`

export const Badge = styled.div`
  align-items: center;
  background-color: ${props => props.theme.bg.surface};
  border: 1px solid ${props => props.theme.border};
  border-radius: 50%;
  color: ${props => props.theme.accent};
  display: flex;
  height: 72px;
  justify-content: center;
  margin-bottom: 24px;
  width: 72px;
`

export const Title = styled.h1`
  color: ${props => props.theme.text.primary};
  font-size: 24px;
  font-weight: 700;
  letter-spacing: -0.01em;
  margin: 0;
`

export const Host = styled.p`
  color: ${props => props.theme.text.primary};
  font-size: 15px;
  font-weight: 600;
  margin: 12px 0 0;
  overflow-wrap: anywhere;
`

export const Sub = styled.p`
  color: ${props => props.theme.text.secondary};
  font-size: 14px;
  line-height: 1.5;
  margin: 8px 0 28px;
`

export const Actions = styled.div`
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: 100%;
  max-width: 260px;
`

export const Quiet = styled.button`
  background: none;
  border: none;
  color: ${props => props.theme.text.secondary};
  cursor: pointer;
  font-size: 13px;
  padding: 4px;
  text-decoration: underline;

  &:hover {
    color: ${props => props.theme.accent};
  }

  &:disabled {
    cursor: default;
    text-decoration: none;
  }
`
