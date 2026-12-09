import { preparePublicIntro, publishPublicIntro } from "./publish-public-intro.mjs";

export function seedPublicIntroFixture(bucket, cwd) {
  return publishPublicIntro(bucket, preparePublicIntro("1".repeat(40), { cwd, fixture: true }));
}
