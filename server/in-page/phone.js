// The phone number library as one file, in place of 'libphonenumber-js/max'.
import '../../vendor/libphonenumber/libphonenumber-max.js';

export const { getCountries, getCountryCallingCode, parsePhoneNumberFromString } = globalThis.libphonenumber;
