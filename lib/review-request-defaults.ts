// How a review request goes out when the business hasn't chosen (Google
// reviews → Send via; companies.review_request_settings.channels). Shared by
// the settings page (what's ticked to start with) and the sender
// (app/api/reviews/dispatch, for settings saved without a choice).
//
//   sms    a text to their mobile
//   email  an email to their address
//   chat   posted in their conversation: the record of the request in the
//          thread (and seen there if they're on the website chat or the Colvy
//          app). Kept on so the request still shows in the conversation when
//          it only went by email.
//
// Chat alone reached almost no one (the customer has to be on the website
// chat at that moment), so text and email are on from the start.
export const DEFAULT_REVIEW_CHANNELS: { chat: boolean; sms: boolean; email: boolean } = { chat: true, sms: true, email: true }
