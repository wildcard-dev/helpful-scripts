#!/usr/bin/env node

const puppeteer = require('puppeteer');
const https = require('https');
const http = require('http');
const fs = require('fs').promises;
const path = require('path');
const zlib = require('zlib');
const { parseStringPromise } = require('xml2js');

async function fetchSitemap(sitemapUrl) {
  return new Promise((resolve, reject) => {
    const protocol = sitemapUrl.startsWith('https') ? https : http;
    const url = new URL(sitemapUrl);

    const options = {
      hostname: url.hostname,
      path: url.pathname + url.search,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        'Accept-Encoding': 'gzip, deflate',
        'Connection': 'keep-alive'
      }
    };

    protocol.get(options, (res) => {
      const chunks = [];

      // Handle different encodings
      let stream = res;
      const encoding = res.headers['content-encoding'];

      if (encoding === 'gzip') {
        stream = res.pipe(zlib.createGunzip());
      } else if (encoding === 'deflate') {
        stream = res.pipe(zlib.createInflate());
      }

      stream.on('data', (chunk) => {
        chunks.push(chunk);
      });

      stream.on('end', () => {
        const data = Buffer.concat(chunks).toString('utf-8');
        resolve(data);
      });

      stream.on('error', (err) => {
        reject(err);
      });
    }).on('error', (err) => {
      reject(err);
    });
  });
}

async function parseSitemapWithRegex(xml) {
  const urls = [];
  const locRegex = /<loc>(https?:\/\/[^<]+)<\/loc>/g;
  let match;

  while ((match = locRegex.exec(xml)) !== null) {
    urls.push(match[1]);
  }

  return urls;
}

async function parseSitemap(xml) {
  try {
    const parserOptions = {
      trim: true,
      normalizeTags: false,
      explicitArray: true,
      tagNameProcessors: [],
      attrNameProcessors: [],
      valueProcessors: [],
      xmlns: true,
      strict: false
    };

    const result = await parseStringPromise(xml, parserOptions);
    const urls = [];

    // Handle standard sitemap
    if (result.urlset && result.urlset.url) {
      result.urlset.url.forEach(url => {
        if (url.loc && url.loc[0]) {
          urls.push(url.loc[0]);
        }
      });
    }

    // Handle sitemap index (contains links to other sitemaps)
    if (result.sitemapindex && result.sitemapindex.sitemap) {
      for (const sitemap of result.sitemapindex.sitemap) {
        if (sitemap.loc && sitemap.loc[0]) {
          console.log(`Found nested sitemap: ${sitemap.loc[0]}`);
          const nestedXml = await fetchSitemap(sitemap.loc[0]);
          const nestedUrls = await parseSitemap(nestedXml);
          urls.push(...nestedUrls);
        }
      }
    }

    // If no URLs found, fall back to regex parsing
    if (urls.length === 0) {
      console.log(`XML parser returned 0 URLs, falling back to regex-based parsing...`);
      return parseSitemapWithRegex(xml);
    }

    return urls;
  } catch (error) {
    console.log(`XML parser failed, falling back to regex-based parsing...`);
    console.log(`Parser error: ${error.message}`);
    return parseSitemapWithRegex(xml);
  }
}

function sanitizeFilename(url) {
  return url
    .replace(/https?:\/\//, '')
    .replace(/[^a-z0-9]/gi, '_')
    .replace(/_+/g, '_')
    .substring(0, 200);
}

async function takeScreenshots(urls, options = {}) {
  const {
    outputDir = './screenshots',
    viewport = { width: 1920, height: 1080 },
    fullPage = true,
    delay = 0,
    format = 'png'
  } = options;

  // Create output directory
  await fs.mkdir(outputDir, { recursive: true });

  console.log(`Starting browser...`);
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  const page = await browser.newPage();
  await page.setViewport(viewport);

  console.log(`Taking screenshots of ${urls.length} pages...\n`);

  for (let i = 0; i < urls.length; i++) {
    const url = urls[i];
    const filename = `${i + 1}_${sanitizeFilename(url)}.${format}`;
    const filepath = path.join(outputDir, filename);

    try {
      console.log(`[${i + 1}/${urls.length}] ${url}`);

      await page.goto(url, {
        waitUntil: 'networkidle2',
        timeout: 30000
      });

      if (delay > 0) {
        await new Promise(resolve => setTimeout(resolve, delay));
      }

      await page.screenshot({
        path: filepath,
        fullPage,
        type: format
      });

      console.log(`  ✓ Saved: ${filename}`);
    } catch (error) {
      console.log(`  ✗ Error: ${error.message}`);
    }
  }

  await browser.close();
  console.log(`\nDone! Screenshots saved to: ${outputDir}`);
}

async function main() {
  const args = process.argv.slice(2);

  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    console.log(`
Usage: node screenshot-sitemap.js <sitemap-url> [options]

Arguments:
  sitemap-url          URL to the sitemap.xml file

Options:
  --output, -o         Output directory (default: ./screenshots)
  --width, -w          Viewport width (default: 1920)
  --height, -h         Viewport height (default: 1080)
  --delay, -d          Delay in ms between screenshots (default: 0)
  --format, -f         Image format: png or jpeg (default: png)
  --exclude, -e        Exclude URLs matching pattern (can be used multiple times)
  --no-fullpage        Disable full page screenshot (viewport only)

Examples:
  node screenshot-sitemap.js https://example.com/sitemap.xml
  node screenshot-sitemap.js https://example.com/sitemap.xml -o ./output -w 1280 -h 720
  node screenshot-sitemap.js https://example.com/sitemap.xml --delay 1000 --format jpeg
  node screenshot-sitemap.js https://example.com/sitemap.xml --exclude /blogpost --exclude /tag
    `);
    process.exit(0);
  }

  const sitemapUrl = args[0];
  const options = {
    outputDir: './screenshots',
    viewport: { width: 1920, height: 1080 },
    fullPage: true,
    delay: 0,
    format: 'png',
    excludePatterns: []
  };

  // Parse options
  for (let i = 1; i < args.length; i++) {
    switch (args[i]) {
      case '--output':
      case '-o':
        options.outputDir = args[++i];
        break;
      case '--width':
      case '-w':
        options.viewport.width = parseInt(args[++i]);
        break;
      case '--height':
      case '-h':
        options.viewport.height = parseInt(args[++i]);
        break;
      case '--delay':
      case '-d':
        options.delay = parseInt(args[++i]);
        break;
      case '--format':
      case '-f':
        options.format = args[++i];
        break;
      case '--exclude':
      case '-e':
        options.excludePatterns.push(args[++i]);
        break;
      case '--no-fullpage':
        options.fullPage = false;
        break;
    }
  }

  try {
    console.log(`Fetching sitemap: ${sitemapUrl}`);
    const xml = await fetchSitemap(sitemapUrl);

    console.log(`Parsing sitemap...`);
    let urls = await parseSitemap(xml);

    console.log(`Found ${urls.length} URLs`);

    // Filter out excluded URLs
    if (options.excludePatterns.length > 0) {
      const originalCount = urls.length;
      urls = urls.filter(url => {
        return !options.excludePatterns.some(pattern => url.includes(pattern));
      });
      const excludedCount = originalCount - urls.length;
      if (excludedCount > 0) {
        console.log(`Excluded ${excludedCount} URLs matching patterns: ${options.excludePatterns.join(', ')}`);
      }
    }

    console.log(`Processing ${urls.length} URLs\n`);

    if (urls.length === 0) {
      console.log('No URLs to process after filtering!');
      process.exit(1);
    }

    await takeScreenshots(urls, options);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

main();
