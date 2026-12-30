/** Carro sem foto: desenho neutro. O selo antigo era da LOCAKAR e aparecia no site e no app de todas as locadoras. */
export const NO_PHOTO = "/vehicles/sem-foto.png";
const STAMP = /\/logos\/locakar-circular\.png$/;
export const hasPhoto = (src?: string | null): src is string => Boolean(src) && !STAMP.test(src!) && src !== NO_PHOTO;
export const carImage = (src?: string | null) => (hasPhoto(src) ? src : NO_PHOTO);
