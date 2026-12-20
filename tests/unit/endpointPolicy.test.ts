import { describe, expect, it } from 'vitest';
import {
  deriveOpenAIChatUrl,
  deriveOpenAIModelsUrl,
  isCleartextApproved,
  normalizeEndpointUrl,
} from '@core/net/endpointPolicy.js';

describe('endpointPolicy', () => {
  it('defaults omitted scheme to https and requires no cleartext approval', () => {
    const res = normalizeEndpointUrl('api.example.com/v1/');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.endpoint.baseUrl).toBe('https://api.example.com/v1');
    expect(res.endpoint.transportKind).toBe('https');
    expect(res.endpoint.requiresCleartextApproval).toBe(false);
    expect(isCleartextApproved(res.endpoint, null)).toBe(true);
  });

  it('classifies RFC1918 LAN IPv4 cleartext endpoints and binds approval strictly to exact baseUrl', () => {
    const res = normalizeEndpointUrl('http://192.168.1.25:8080/proxy/v1/');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.endpoint.baseUrl).toBe('http://192.168.1.25:8080/proxy/v1');
    expect(res.endpoint.transportKind).toBe('http-lan-ipv4');
    expect(res.endpoint.requiresCleartextApproval).toBe(true);

    expect(isCleartextApproved(res.endpoint, null)).toBe(false);
    expect(isCleartextApproved(res.endpoint, 'http://192.168.1.25:8080/other/v1')).toBe(false);
    expect(isCleartextApproved(res.endpoint, 'http://192.168.1.25:8080/proxy/v1')).toBe(true);
  });

  it('rejects embedded credentials, query strings, fragments, and backslashes', () => {
    expect(normalizeEndpointUrl('https://user:pass@api.example.com/v1').ok).toBe(false);
    expect(normalizeEndpointUrl('http://192.168.1.2:8080/v1?key=123').ok).toBe(false);
    expect(normalizeEndpointUrl('http://192.168.1.2:8080\\v1').ok).toBe(false);
  });

  it('derives chat completions and models URLs cleanly across base path styles', () => {
    expect(deriveOpenAIChatUrl('http://192.168.1.8:8080')).toBe(
      'http://192.168.1.8:8080/v1/chat/completions',
    );
    expect(deriveOpenAIChatUrl('http://192.168.1.8:8080/v1')).toBe(
      'http://192.168.1.8:8080/v1/chat/completions',
    );
    expect(deriveOpenAIModelsUrl('http://192.168.1.8:8080/tenant/v1/chat/completions')).toBe(
      'http://192.168.1.8:8080/tenant/v1/models',
    );
  });
});
