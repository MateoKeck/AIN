// The product's name and messaging, in one place. Change it here (or with APP_NAME) and it changes
// in the app, the spoken briefing, the broadcast graphics and the installable app manifest.
const name = (process.env.APP_NAME || 'AINA').trim().slice(0, 40) || 'AINA';

export const BRAND = {
  name,
  edition: `${name} Daily`,                       // what a day's issue is called, on screen and in speech
  tagline: 'Your news. Your way.',
  promise: 'Stay informed, not addicted.',
  pitch: 'One personalized daily edition. Four ways to stay informed.',
  formats: [
    ['Read', 'when you have time.'],
    ['Listen', 'when you’re on the move.'],
    ['Watch', 'when you want a broadcast.'],
    ['Scroll', 'when you have a few minutes.'],
  ],
};
