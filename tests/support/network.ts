import type { Page } from '@playwright/test';

const layoutResourcePrefixes = [
  'https://storage.yandexcloud.net/zvenfit/v2/css/',
  'https://storage.yandexcloud.net/zvenfit/v2/fonts/',
  'https://fonts.bunny.net/',
  // The Bunny Fonts stylesheet now points every Roboto and Roboto Condensed
  // file at the Fontsource packages on jsDelivr. Without them the fallback
  // font is wider and the layout contracts measure a page visitors never see.
  'https://cdn.jsdelivr.net/fontsource/fonts/',
] as const;
const runtimeResourcePrefixes = [
  'https://storage.yandexcloud.net/zvenfit/v2/js/',
] as const;

// Hosts the suite deliberately lets the browser reach when layout or runtime
// resources are allowed. The staging config sends them past its CONNECT proxy.
export const directResourceHosts = [
  ...new Set([...layoutResourcePrefixes, ...runtimeResourcePrefixes].map(prefix => new URL(prefix).hostname)),
];

type NetworkOptions = {
  allowExternalDocuments?: boolean;
  allowLayoutResources?: boolean;
  allowRuntimeResources?: boolean;
};

function astroVendorType(pathname: string): 'script' | 'stylesheet' | 'font' | undefined {
  if (!pathname.startsWith('/_astro/')) return;

  // Astro inserts the build hash immediately before the original extension.
  const basename = pathname.slice(pathname.lastIndexOf('/') + 1).replace(/\.[\w-]{6,}(?=\.[^.]+$)/, '');
  if (/^(?:jquery(?:-\d+(?:\.\d+)*)?|webflow)(?:\.min)?\.js$/i.test(basename)) return 'script';
  if (/^(?:normalize|webflow)(?:\.min)?\.css$/i.test(basename)) return 'stylesheet';
  if (/\.(?:woff2?|ttf|otf)$/i.test(basename)) return 'font';
}

export function createResourceFilter(
  baseURL: string,
  {
    allowExternalDocuments = true,
    allowLayoutResources = false,
    allowRuntimeResources = false,
  }: NetworkOptions = {},
) {
  const allowedOrigin = new URL(baseURL).origin;

  return (requestUrl: string, resourceType: string): boolean => {
    if (['image', 'media'].includes(resourceType)) return false;

    const url = new URL(requestUrl);
    if (url.origin === allowedOrigin) {
      const vendorType = astroVendorType(url.pathname);
      if (!vendorType) return true;

      const allowed = vendorType === 'script' ? allowRuntimeResources : allowLayoutResources;
      return allowed && resourceType === vendorType;
    }

    const isAllowedLayoutResource =
      allowLayoutResources &&
      ['font', 'stylesheet'].includes(resourceType) &&
      layoutResourcePrefixes.some(prefix => requestUrl.startsWith(prefix));
    const isAllowedRuntimeResource =
      allowRuntimeResources &&
      resourceType === 'script' &&
      runtimeResourcePrefixes.some(prefix => requestUrl.startsWith(prefix));
    const isAllowedExternalDocument = allowExternalDocuments && resourceType === 'document';
    return isAllowedLayoutResource || isAllowedRuntimeResource || isAllowedExternalDocument;
  };
}

export async function blockNonEssentialResources(
  page: Page,
  baseURL: string,
  options: NetworkOptions = {},
): Promise<void> {
  const isAllowed = createResourceFilter(baseURL, options);
  await page.route('**/*', route => {
    const request = route.request();
    return isAllowed(request.url(), request.resourceType()) ? route.continue() : route.abort();
  });
}
