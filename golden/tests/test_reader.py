import cv2
import numpy as np
import pytest

from seeker_golden.extract import enlargement
from seeker_golden.lowerthird import TextReader, find_region


def strip(width, height, text, size):
    image = np.zeros((height, width), np.uint8)
    cv2.putText(image, text, (width // 5, height // 2), cv2.FONT_HERSHEY_SIMPLEX, size, 255, max(1, round(2 * size)), cv2.LINE_AA)
    return image


def test_a_strip_is_looked_at_in_the_size_it_is_given():
    # The reader's own setting makes the short side 736, which made a strip like this 6500 wide: five times slower.
    reader = TextReader(2)
    looked_at, infer = [], reader._ocr.text_det.infer
    reader._ocr.text_det.infer = lambda image: looked_at.append(image.shape[-2:]) or infer(image)
    lines = reader(strip(1920, 324, "RIVER MORNING", 2))
    assert [line.text.replace(" ", "") for line in lines] == ["RIVERMORNING"]
    assert max(looked_at[0]) <= 1920 + 32


@pytest.mark.parametrize(("letters", "width", "times"), [(15, 640, 3.0), (30, 1280, 1.5), (48, 1920, 1.0), (96, 1920, 0.5)])
def test_small_letters_are_enlarged_until_the_reader_sees_the_spaces(letters, width, times):
    assert enlargement(letters, width) == pytest.approx(times)


def test_words_are_found_in_a_small_picture_too():
    sizes = []

    def read(image):
        sizes.append(image.shape[:2])
        return TextReader(2)(image)

    small = np.zeros((360, 640, 3), np.uint8)
    cv2.putText(small, "RIVER MORNING", (200, 310), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1, cv2.LINE_AA)
    (_, top, _, height), letters = find_region([small] * 4, read)
    assert sizes[0] == (360, 1280)
    assert top < 300 / 360 < 310 / 360 < top + height
    assert 8 < letters < 25  # in pixels of the picture, not of the enlarged one
